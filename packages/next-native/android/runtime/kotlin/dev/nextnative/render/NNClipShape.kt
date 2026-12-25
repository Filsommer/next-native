// CSS `clip-path` on a box (Masking 1 §3.1, Shapes 1 §3): a basic shape (`inset()`, `circle()`, `ellipse()`,
// `polygon()`, `rect()`, `xywh()`, `path()`) in a reference box (border-box by default; padding-box, content-box,
// margin-box; fill-box is the content box and stroke-box/view-box the border box of a CSS box), or the reference box
// alone with its rounded corners. The converter writes the value as CSS text with px lengths (props.ts
// clipShapeText); an inline style passes it as written. `url(#id)` is SVG content's (NNSVG). Port of iOS
// DOM/NNClipShape.swift.
package dev.nextnative.render

import android.graphics.Path
import android.graphics.RectF
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNCSSText.Token
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

internal object NNClipShape {
    /** A box's legacy `clip` as a rect() shape: only an absolutely positioned box (`absolute`, `fixed`) is clipped. */
    fun legacyClip(s: dev.nextnative.style.NNComputedStyle): String? {
        val p = s[dev.nextnative.style.NNProp.position].keyword
        if (p != "absolute" && p != "fixed") return null
        val t = s[dev.nextnative.style.NNProp.clip].keyword ?: return null
        return if (t.startsWith("rect(")) t else null
    }

    /** The box's geometry, CSS px: border-box size, border widths, padding and margins (top, right, bottom, left) and its
     *  fitted corner radii (x, y of top-left, top-right, bottom-right, bottom-left). */
    class Box(val w: Float, val h: Float, val border: FloatArray, val padding: FloatArray, val margin: FloatArray, val radii: FloatArray)

    private sealed class Kind {
        object Whole : Kind()
        class Inset(val v: List<NNStyleValue>, val r: List<NNStyleValue>) : Kind() // t r b l; radii x (tl tr br bl) then y
        class Edges(val fn: String, val e: List<NNStyleValue?>, val r: List<NNStyleValue>) : Kind() // rect / xywh: auto = null
        class Circle(val r: NNStyleValue, val at: NNStyleValue) : Kind()
        class Ellipse(val rx: NNStyleValue, val ry: NNStyleValue, val at: NNStyleValue) : Kind()
        class Polygon(val points: List<Pair<NNStyleValue, NNStyleValue>>) : Kind()
        class Svg(val d: String) : Kind()
        /** CSS Shapes 2 `shape()`: its commands, resolved against the reference box into path data (`svgPath`) */
        class Commands(val list: List<Command>) : Kind()
    }

    /** A `shape()` command (CSS Shapes 2 §3.1.2): its letter (M L H V C Q S T A Z), whether `by` (relative to the
     *  current point), its end point (x, y), its control points (each with what it is relative to: `start`, `end`,
     *  `origin`), and an arc's radii, rotation and flags. */
    private class Command(val op: Char, val by: Boolean = false, val to: List<NNStyleValue> = emptyList()) {
        val controls = ArrayList<Pair<List<NNStyleValue>, String>>()
        val radii = ArrayList<NNStyleValue>()
        var rotate = 0.0
        var large = false
        var cw = false
    }

    private class Shape(val kind: Kind, val box: String, val evenOdd: Boolean)

    private val cache = HashMap<String, Shape?>()

    // Animated shapes vary per frame. Share a bounded cache between nn-core and the drawing thread.
    @Synchronized private fun cached(text: String): Shape? {
        if (cache.containsKey(text)) return cache[text]
        val shape = parse(text)
        if (cache.size >= 256) cache.clear()
        cache[text] = shape
        return shape
    }

    /** CSS Shapes 1. Keep percentages until paint, including the two sets of corner radii. */
    fun interpolateInset(a: NNStyleValue, b: NNStyleValue, u: Double): NNStyleValue? {
        val x = a.keyword?.let(::cached) ?: return null
        val y = b.keyword?.let(::cached) ?: return null
        if (x.box != y.box) return null
        val from = x.kind as? Kind.Inset ?: return null
        val to = y.kind as? Kind.Inset ?: return null
        if (u == 0.0) return a
        if (u == 1.0) return b
        fun parts(v: NNStyleValue): Pair<Double, Double> = when (v) {
            is NNStyleValue.Percent -> v.value to 0.0
            is NNStyleValue.Lst -> parts(v.items[0]).first to (v.items[1].number ?: 0.0)
            else -> 0.0 to (v.number ?: 0.0)
        }
        fun length(a: NNStyleValue, b: NNStyleValue): String {
            val (q, n) = parts(a)
            val (p, m) = parts(b)
            val percent = q + (p - q) * u
            val px = n + (m - n) * u
            if (percent == 0.0) return "${px}px"
            if (px == 0.0) return "$percent%"
            return "calc($percent% ${if (px < 0) "-" else "+"} ${abs(px)}px)"
        }
        val edges = from.v.zip(to.v, ::length).joinToString(" ")
        val round = if (from.r.any { it.number != 0.0 } || to.r.any { it.number != 0.0 }) {
            val values = from.r.zip(to.r, ::length)
            " round " + values.take(4).joinToString(" ") + " / " + values.takeLast(4).joinToString(" ")
        } else ""
        val box = if (x.box == "border-box") "" else " " + x.box
        return NNStyleValue.Keyword("inset($edges$round)$box")
    }

    /** The reference box a value names (`border-box` when none), null when it is no basic shape or box. */
    fun referenceBox(text: String): String? {
        val shape = cached(text)
        return shape?.box
    }

    /** The clip path in CSS px in the box's own coordinates (its border box at the origin), its fill type set; null: no
     *  basic shape or box (`none`, `url()`, or a value it cannot read: no clip, as an invalid value). */
    fun path(text: String, b: Box): Path? {
        val shape = cached(text)
        shape ?: return null
        // the reference box, as insets from the border box (negative outwards)
        val ins = when (shape.box) {
            "padding-box" -> b.border
            "content-box", "fill-box" -> FloatArray(4) { b.border[it] + b.padding[it] }
            "margin-box" -> FloatArray(4) { -b.margin[it] }
            else -> FloatArray(4)
        }
        val ref = RectF(ins[3], ins[0], ins[3] + max(b.w - ins[1] - ins[3], 0f), ins[0] + max(b.h - ins[0] - ins[2], 0f))
        val rw = ref.width()
        val rh = ref.height()
        fun len(v: NNStyleValue, base: Float): Float = when (v) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> (v.value / 100).toFloat() * base
            is NNStyleValue.Lst -> v.items.fold(0f) { a, x -> a + len(x, base) }
            else -> 0f
        }
        val path = Path()
        when (val k = shape.kind) {
            is Kind.Whole -> {
                // the reference box's corners: the border radii shrunk by the borders (and padding), or grown by the margins
                val radii = NNRadii.inner(b.radii, ins)
                roundedRect(path, ref, FloatArray(4) { radii[it * 2] }, FloatArray(4) { radii[it * 2 + 1] })
            }
            is Kind.Inset -> {
                var top = len(k.v[0], rh); var right = len(k.v[1], rw); var bottom = len(k.v[2], rh); var left = len(k.v[3], rw)
                // insets adding up to more than the box shrink proportionally (Shapes 1 §3.1)
                if (left + right > rw && left + right > 0) { val f = rw / (left + right); left *= f; right *= f }
                if (top + bottom > rh && top + bottom > 0) { val f = rh / (top + bottom); top *= f; bottom *= f }
                val rect = RectF(ref.left + left, ref.top + top, ref.left + left + max(rw - left - right, 0f), ref.top + top + max(rh - top - bottom, 0f))
                roundedRect(path, rect, FloatArray(4) { len(k.r[it], rw) }, FloatArray(4) { len(k.r[it + 4], rh) })
            }
            is Kind.Edges -> {
                val zero = NNStyleValue.Num(0.0)
                val rect = if (k.fn == "xywh") {
                    val x = len(k.e[0] ?: zero, rw); val y = len(k.e[1] ?: zero, rh)
                    RectF(x, y, x + max(len(k.e[2] ?: zero, rw), 0f), y + max(len(k.e[3] ?: zero, rh), 0f))
                } else { // rect(top right bottom left), each from the top or left edge; auto = the box's own edge
                    val top = k.e[0]?.let { len(it, rh) } ?: 0f; val right = k.e[1]?.let { len(it, rw) } ?: rw
                    val bottom = k.e[2]?.let { len(it, rh) } ?: rh; val left = k.e[3]?.let { len(it, rw) } ?: 0f
                    RectF(left, top, left + max(right - left, 0f), top + max(bottom - top, 0f))
                }
                rect.offset(ref.left, ref.top)
                roundedRect(path, rect, FloatArray(4) { len(k.r[it], rw) }, FloatArray(4) { len(k.r[it + 4], rh) })
            }
            is Kind.Circle -> {
                val (cx, cy) = center(k.at, ref, ::len)
                val r = when (k.r.keyword) {
                    "closest-side" -> minOf(abs(cx - ref.left), abs(ref.right - cx), abs(cy - ref.top), abs(ref.bottom - cy))
                    "farthest-side" -> maxOf(abs(cx - ref.left), abs(ref.right - cx), abs(cy - ref.top), abs(ref.bottom - cy))
                    else -> len(k.r, sqrt(rw * rw + rh * rh) / sqrt(2f))
                }
                path.addOval(RectF(cx - r, cy - r, cx + r, cy + r), Path.Direction.CW)
            }
            is Kind.Ellipse -> {
                val (cx, cy) = center(k.at, ref, ::len)
                fun radius(v: NNStyleValue, lo: Float, hi: Float, base: Float): Float = when (v.keyword) {
                    "closest-side" -> min(abs(lo), abs(hi))
                    "farthest-side" -> max(abs(lo), abs(hi))
                    else -> max(len(v, base), 0f)
                }
                val x = radius(k.rx, cx - ref.left, ref.right - cx, rw)
                val y = radius(k.ry, cy - ref.top, ref.bottom - cy, rh)
                path.addOval(RectF(cx - x, cy - y, cx + x, cy + y), Path.Direction.CW)
            }
            is Kind.Polygon -> {
                k.points.forEachIndexed { i, (x, y) ->
                    val px = ref.left + len(x, rw)
                    val py = ref.top + len(y, rh)
                    if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
                }
                path.close()
            }
            is Kind.Svg -> path.addPath(NNSVGPath.parse(k.d), ref.left, ref.top)
            is Kind.Commands -> path.addPath(NNSVGPath.parse(svgPath(k.list, rw, rh, ::len)), ref.left, ref.top)
        }
        path.fillType = if (shape.evenOdd) Path.FillType.EVEN_ODD else Path.FillType.WINDING
        return path
    }

    /** `shape()`'s commands as absolute SVG path data in the reference box's coordinates (percentages of its width or
     *  height; `by` points from the current point; control points from the segment's start, end or the box's origin). */
    private fun svgPath(list: List<Command>, w: Float, h: Float, len: (NNStyleValue, Float) -> Float): String {
        var cx = 0f; var cy = 0f; var sx = 0f; var sy = 0f
        val out = ArrayList<String>()
        fun pt(v: List<NNStyleValue>) = floatArrayOf(if (v.isNotEmpty()) len(v[0], w) else 0f, if (v.size > 1) len(v[1], h) else 0f)
        fun n(x: Float) = String.format(java.util.Locale.ROOT, "%.4f", x.toDouble())
        for (c in list) {
            var e = pt(c.to)
            when (c.op) {
                'H' -> e = floatArrayOf(if (c.by) cx + e[0] else e[0], cy)
                'V' -> { val y = pt(listOf(NNStyleValue.Num(0.0)) + c.to)[1]; e = floatArrayOf(cx, if (c.by) cy + y else y) }
                'Z' -> e = floatArrayOf(sx, sy)
                else -> if (c.by) e = floatArrayOf(cx + e[0], cy + e[1])
            }
            val controls = c.controls.map { (p, from) ->
                val d = pt(p)
                val a = when (from) { "start" -> floatArrayOf(cx, cy); "end" -> e; "origin" -> floatArrayOf(0f, 0f); else -> if (c.by) floatArrayOf(cx, cy) else floatArrayOf(0f, 0f) }
                floatArrayOf(a[0] + d[0], a[1] + d[1])
            }
            when (c.op) {
                'M' -> { out.add("M ${n(e[0])} ${n(e[1])}"); sx = e[0]; sy = e[1] }
                'L', 'H', 'V' -> out.add("L ${n(e[0])} ${n(e[1])}")
                'C', 'Q', 'S' -> {
                    val letter = if (c.op == 'S') (if (controls.isEmpty()) 'T' else 'S') else (if (controls.size == 2) 'C' else 'Q')
                    out.add("$letter " + (controls.map { "${n(it[0])} ${n(it[1])}" } + "${n(e[0])} ${n(e[1])}").joinToString(" "))
                }
                'A' -> {
                    // one radius is both, a percentage of the normalized diagonal (CSS Shapes 2 §shape(): `of 10%` on 400 × 300
                    // is 10 % of 353.6, a circle; WPT clip-path-shape-011); two are against the width and the height
                    val diagonal = sqrt((w * w + h * h) / 2)
                    val rx = if (c.radii.size > 1) len(c.radii[0], w) else c.radii.firstOrNull()?.let { len(it, diagonal) } ?: 0f
                    val ry = if (c.radii.size > 1) len(c.radii[1], h) else rx
                    out.add("A ${n(abs(rx))} ${n(abs(ry))} ${c.rotate} ${if (c.large) 1 else 0} ${if (c.cw) 1 else 0} ${n(e[0])} ${n(e[1])}")
                }
                else -> out.add("Z")
            }
            cx = e[0]; cy = e[1]
        }
        return out.joinToString(" ")
    }

    private fun center(at: NNStyleValue, ref: RectF, len: (NNStyleValue, Float) -> Float): Pair<Float, Float> {
        val xy = at.list
        if (xy == null || xy.size != 2) return Pair(ref.centerX(), ref.centerY())
        return Pair(ref.left + len(xy[0], ref.width()), ref.top + len(xy[1], ref.height()))
    }

    /** A rectangle with elliptical corners (x and y radii per corner, tl tr br bl), scaled down together until
     *  adjacent corners fit (Backgrounds 3 §5.5). */
    private fun roundedRect(p: Path, r: RectF, rx: FloatArray, ry: FloatArray) {
        val x = FloatArray(4) { max(rx[it], 0f) }
        val y = FloatArray(4) { max(ry[it], 0f) }
        if (x.none { it > 0 } || y.none { it > 0 }) { p.addRect(r, Path.Direction.CW); return }
        var f = 1f
        for ((len, sum) in listOf(r.width() to x[0] + x[1], r.width() to x[2] + x[3], r.height() to y[0] + y[3], r.height() to y[1] + y[2]))
            if (sum > 0) f = min(f, len / sum)
        for (i in 0 until 4) { x[i] *= f; y[i] *= f }
        val k = 0.5523f // cubic Bézier approximation of a quarter ellipse
        p.moveTo(r.left + x[0], r.top)
        p.lineTo(r.right - x[1], r.top)
        p.cubicTo(r.right - x[1] * (1 - k), r.top, r.right, r.top + y[1] * (1 - k), r.right, r.top + y[1])
        p.lineTo(r.right, r.bottom - y[2])
        p.cubicTo(r.right, r.bottom - y[2] * (1 - k), r.right - x[2] * (1 - k), r.bottom, r.right - x[2], r.bottom)
        p.lineTo(r.left + x[3], r.bottom)
        p.cubicTo(r.left + x[3] * (1 - k), r.bottom, r.left, r.bottom - y[3] * (1 - k), r.left, r.bottom - y[3])
        p.lineTo(r.left, r.top + y[0])
        p.cubicTo(r.left, r.top + y[0] * (1 - k), r.left + x[0] * (1 - k), r.top, r.left + x[0], r.top)
        p.close()
    }

    // MARK: parsing

    private val BOXES = setOf("border-box", "padding-box", "content-box", "margin-box", "fill-box", "stroke-box", "view-box")
    private val ROUND = Token.Ident("round")
    private val AT = Token.Ident("at")

    private fun parse(text: String): Shape? {
        val groups = NNCSSText.tokenize(text)
        val tokens = groups.singleOrNull() ?: return null
        if (tokens.isEmpty() || tokens.size > 2) return null
        var box = "border-box"
        var kind: Kind? = null
        val evenOdd = BooleanArray(1)
        for (t in tokens) {
            if (t is Token.Ident && t.name.lowercase() in BOXES) box = t.name.lowercase()
            else if (t is Token.Function && kind == null) kind = shape(t.name.lowercase(), t.args, evenOdd) ?: return null
            else return null
        }
        return Shape(kind ?: Kind.Whole, box, evenOdd[0])
    }

    /** `<length-percentage>{1,4} [round <border-radius>]`: the four values (CSS side order) and radii (x ×4, y ×4). */
    private fun boxArgs(a: List<Token>, allowAuto: Boolean): Pair<List<NNStyleValue?>, List<NNStyleValue>>? {
        val split = a.indexOf(ROUND).let { if (it < 0) a.size else it }
        val v = ArrayList<NNStyleValue?>()
        for (t in a.subList(0, split)) {
            if (allowAuto && t == Token.Ident("auto")) { v.add(null); continue }
            v.add(NNCSSText.length(t) ?: return null)
        }
        if (v.size !in 1..4) return null
        var radii: List<NNStyleValue> = List(8) { NNStyleValue.Num(0.0) }
        if (split < a.size) {
            val rest = a.subList(split + 1, a.size)
            val slash = rest.indexOf(Token.Op('/'))
            fun four(ts: List<Token>): List<NNStyleValue>? {
                val l = ts.mapNotNull { NNCSSText.length(it) }
                if (l.size != ts.size || l.size !in 1..4) return null
                return listOf(l[0], if (l.size > 1) l[1] else l[0], if (l.size > 2) l[2] else l[0], if (l.size > 3) l[3] else if (l.size > 1) l[1] else l[0])
            }
            val x = four(if (slash < 0) rest else rest.subList(0, slash)) ?: return null
            val y = if (slash < 0) x else four(rest.subList(slash + 1, rest.size)) ?: return null
            radii = x + y
        }
        val n = v.size
        return Pair(listOf(v[0], if (n > 1) v[1] else v[0], if (n > 2) v[2] else v[0], if (n > 3) v[3] else if (n > 1) v[1] else v[0]), radii)
    }

    private fun at(a: List<Token>): NNStyleValue? {
        val i = a.indexOf(AT)
        if (i < 0) return if (a.isEmpty()) NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), NNStyleValue.Percent(50.0))) else null
        return NNCSSText.position(a.subList(i + 1, a.size))
    }

    private fun radius(t: Token): NNStyleValue? {
        if (t is Token.Ident && (t.name == "closest-side" || t.name == "farthest-side")) return NNStyleValue.Keyword(t.name)
        return NNCSSText.length(t)
    }

    private fun fillRule(groups: List<List<Token>>, evenOdd: BooleanArray): List<List<Token>> {
        val rule = (groups.firstOrNull()?.singleOrNull() as? Token.Ident)?.name
        if (rule != "evenodd" && rule != "nonzero") return groups
        evenOdd[0] = rule == "evenodd"
        return groups.drop(1)
    }

    private fun shape(name: String, args: List<List<Token>>, evenOdd: BooleanArray): Kind? {
        val first = args.firstOrNull() ?: emptyList()
        when (name) {
            "inset" -> {
                if (args.size != 1) return null
                val (v, r) = boxArgs(first, false) ?: return null
                return Kind.Inset(v.map { it ?: NNStyleValue.Num(0.0) }, r)
            }
            "rect", "xywh" -> {
                if (args.size != 1) return null
                val (v, r) = boxArgs(first, name == "rect") ?: return null
                if (first.takeWhile { it != ROUND }.size != 4) return null
                return Kind.Edges(name, v, r)
            }
            "circle", "ellipse" -> {
                if (args.size > 1) return null
                val atIndex = first.indexOf(AT).let { if (it < 0) first.size else it }
                val head = first.subList(0, atIndex)
                val pos = at(first.subList(atIndex, first.size)) ?: return null
                val rs = head.mapNotNull { radius(it) }
                if (rs.size != head.size) return null
                val side = NNStyleValue.Keyword("closest-side")
                if (name == "circle") return if (head.size <= 1) Kind.Circle(rs.firstOrNull() ?: side, pos) else null
                return if (head.isEmpty() || head.size == 2) Kind.Ellipse(rs.firstOrNull() ?: side, rs.lastOrNull() ?: side, pos) else null
            }
            "polygon" -> {
                val points = ArrayList<Pair<NNStyleValue, NNStyleValue>>()
                for (g in fillRule(args, evenOdd)) {
                    if (g.size != 2) return null
                    points.add(Pair(NNCSSText.length(g[0]) ?: return null, NNCSSText.length(g[1]) ?: return null))
                }
                return if (points.isEmpty()) null else Kind.Polygon(points)
            }
            "shape" -> {
                if (args.isEmpty()) return null
                val head = args[0].toMutableList()
                (head.firstOrNull() as? Token.Ident)?.name?.let { if (it == "evenodd" || it == "nonzero") { evenOdd[0] = it == "evenodd"; head.removeAt(0) } }
                if (head.firstOrNull() != Token.Ident("from") || head.size < 2) return null
                fun pos(t: List<Token>): List<NNStyleValue>? = if (t.isEmpty() || t.size > 2) null else NNCSSText.position(t).list
                fun pair(t: List<Token>): List<NNStyleValue>? {
                    val l = t.mapNotNull { NNCSSText.length(it) }
                    return if (t.size == 2 && l.size == 2) l else null
                }
                val from = pos(head.drop(1)) ?: return null
                val list = arrayListOf(Command('M', to = from))
                for (g in args.drop(1)) {
                    val verb = (g.firstOrNull() as? Token.Ident)?.name ?: return null
                    if (verb == "close") { if (g.size != 1) return null; list.add(Command('Z')); continue }
                    val mode = (g.getOrNull(1) as? Token.Ident)?.name
                    if (g.size < 3 || (mode != "to" && mode != "by")) return null
                    val by = mode == "by"
                    val rest = g.subList(2, g.size)
                    fun point(t: List<Token>) = if (by) pair(t) else pos(t)
                    when (verb) {
                        "line", "move" -> list.add(Command(if (verb == "line") 'L' else 'M', by, point(rest) ?: return null))
                        "hline", "vline" -> {
                            if (rest.size != 1) return null
                            var v = NNCSSText.length(rest[0])
                            val k = (rest[0] as? Token.Ident)?.name
                            if (v == null && k != null && !by) { // `hline to right`, `vline to center`
                                v = mapOf("left" to 0.0, "top" to 0.0, "center" to 50.0, "right" to 100.0, "bottom" to 100.0)[k]?.let { NNStyleValue.Percent(it) }
                            }
                            list.add(Command(if (verb == "hline") 'H' else 'V', by, listOf(v ?: return null)))
                        }
                        "curve", "smooth" -> {
                            val with = rest.indexOf(Token.Ident("with")).let { if (it < 0) rest.size else it }
                            val cmd = Command(if (verb == "curve") 'C' else 'S', by, point(rest.subList(0, with)) ?: return null)
                            if (with < rest.size) {
                                val tail = rest.subList(with + 1, rest.size)
                                val parts = ArrayList<List<Token>>()
                                var cur = ArrayList<Token>()
                                for (t in tail) if (t == Token.Op('/')) { parts.add(cur); cur = ArrayList() } else cur.add(t)
                                parts.add(cur)
                                for (part in parts) {
                                    var t: List<Token> = part
                                    var anchor = ""
                                    val f = t.indexOf(Token.Ident("from"))
                                    val last = (t.lastOrNull() as? Token.Ident)?.name
                                    if (f >= 0 && last != null && last in setOf("start", "end", "origin")) { anchor = last; t = t.subList(0, f) }
                                    val c = (if (by || anchor.isNotEmpty()) pair(t) ?: pos(t) else pos(t)) ?: return null
                                    cmd.controls.add(Pair(c, anchor))
                                }
                            }
                            if (if (verb == "curve") cmd.controls.size !in 1..2 else cmd.controls.size > 1) return null
                            list.add(cmd)
                        }
                        "arc" -> {
                            val of = rest.indexOf(Token.Ident("of"))
                            if (of < 0) return null
                            val cmd = Command('A', by, point(rest.subList(0, of)) ?: return null)
                            var i = of + 1
                            while (i < rest.size) { val l = NNCSSText.length(rest[i]) ?: break; cmd.radii.add(l); i++ }
                            if (cmd.radii.size !in 1..2) return null
                            while (i < rest.size) {
                                when ((rest[i] as? Token.Ident)?.name) {
                                    "cw" -> cmd.cw = true
                                    "ccw" -> cmd.cw = false
                                    "large" -> cmd.large = true
                                    "small" -> cmd.large = false
                                    "rotate" -> { i++; cmd.rotate = rest.getOrNull(i)?.let { NNCSSText.angle(it) } ?: return null }
                                    else -> return null
                                }
                                i++
                            }
                            list.add(cmd)
                        }
                        else -> return null
                    }
                }
                return Kind.Commands(list)
            }
            "path" -> {
                val g = fillRule(args, evenOdd)
                val d = (g.singleOrNull()?.singleOrNull() as? Token.Str)?.text ?: return null
                return Kind.Svg(d)
            }
        }
        return null
    }
}

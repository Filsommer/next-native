// Which file an `<img>` shows (SPEC §4.1). `srcset`/`sizes` pick a candidate as Chrome does: `w` descriptors become
// densities over the `sizes` slot (the first entry whose media condition matches, else 100vw), and the candidate is the
// smallest whose density reaches the screen's scale, else the largest (what Chrome picks: commerce's hero at 402 CSS px
// and 3x takes 1920w, not 1200w at a density of 2.985). next/image writes Next's srcset for the default loader
// (get-img-props.js generateImgAttrs: the optimizer URL `/_next/image?url=…&w=…&q=…` at Next's widths), so a picture
// that only exists behind the optimizer draws and a 3 MB original is fetched as the ~60 KB variant Chrome gets. The twin
// of ios/Runtime/Model/NNImageSource.swift (same vectors: android/tests/kotlin/ImageSourceTests.kt, ios/Tests/Flight).
package dev.nextnative.model

/** next.config `images` (the manifest's `images`, compiler/next-config.ts imageConfig). */
data class NNImageConfig(
    val deviceSizes: List<Double>,
    val imageSizes: List<Double>,
    /** the optimizer's path, `/_next/image` */
    val path: String,
    /** `default`; anything else runs the app's loader in JS (next/image is then an island) */
    val loader: String,
    val unoptimized: Boolean,
    val qualities: List<Double>?,
    val dangerouslyAllowSVG: Boolean,
) {
    companion object {
        /** The manifest's `images` (a parsed JSON object), null when absent. */
        fun from(v: Any?): NNImageConfig? {
            val m = v as? Map<*, *> ?: return null
            fun sizes(k: String) = (m[k] as? List<*>)?.mapNotNull { NNJSON.asDouble(it) } ?: emptyList()
            return NNImageConfig(sizes("deviceSizes"), sizes("imageSizes"), m["path"] as? String ?: "/_next/image",
                m["loader"] as? String ?: "default", m["unoptimized"] == true,
                (m["qualities"] as? List<*>)?.mapNotNull { NNJSON.asDouble(it) }, m["dangerouslyAllowSVG"] == true)
        }
    }
}

data class NNNextImageAttrs(val src: String, val srcSet: String?, val sizes: String?)

object NNImageSource {
    private val viewportWidths = Regex("""(?:^|\s)(1?\d?\d)vw""")

    /** next/image's `src`, `srcSet` and `sizes` for the default loader, as Next's getImgProps writes them; `src` as
     *  given when unoptimized (the prop, the config, data:/blob: URLs, SVG files without dangerouslyAllowSVG). */
    fun nextImage(src: String, width: Double?, quality: Double?, sizes: String?, unoptimized: Boolean, c: NNImageConfig): NNNextImageAttrs {
        if (unoptimized || c.unoptimized || src.startsWith("data:") || src.startsWith("blob:") ||
            (!c.dangerouslyAllowSVG && src.substringBefore('?').endsWith(".svg"))) return NNNextImageAttrs(src, null, null)
        val all = (c.deviceSizes + c.imageSizes).sorted()
        val widths: List<Double>
        val kind: String
        if (sizes != null) {
            val percents = viewportWidths.findAll(sizes).mapNotNull { it.groupValues[1].toDoubleOrNull() }.toList()
            val smallest = (percents.minOrNull() ?: 0.0) * 0.01
            widths = if (percents.isEmpty()) all else all.filter { it >= (c.deviceSizes.firstOrNull() ?: 0.0) * smallest }
            kind = "w"
        } else if (width != null) {
            val out = ArrayList<Double>()
            for (w in listOf(width, width * 2)) {
                val p = all.firstOrNull { it >= w } ?: all.lastOrNull() ?: w
                if (p !in out) out.add(p)
            }
            widths = out
            kind = "x"
        } else {
            widths = c.deviceSizes
            kind = "w"
        }
        val q = quality?.takeIf { it != 0.0 } ?: 75.0 // Next's findClosestQuality: the closest of qualities, from qualities[0]
        val qs = c.qualities
        val chosenQuality = if (qs.isNullOrEmpty()) q else qs.fold(qs[0]) { prev, cur -> if (Math.abs(cur - q) < Math.abs(prev - q)) cur else prev }
        val (bare, dpl) = deployment(src)
        fun url(w: Double) = "${c.path}?url=${encodeURIComponent(bare)}&w=${w.toLong()}&q=${chosenQuality.toLong()}${dpl?.let { "&dpl=$it" } ?: ""}"
        val srcSet = widths.mapIndexed { i, w -> "${url(w)} ${if (kind == "w") w.toLong() else (i + 1).toLong()}$kind" }.joinToString(", ")
        return NNNextImageAttrs(url(widths.lastOrNull() ?: 0.0), srcSet, sizes ?: if (kind == "w") "100vw" else null)
    }

    /** The URL an `<img>` shows: its `srcset`'s candidate for the viewport width and screen scale, else `src`. */
    fun chosen(props: Map<String, NNValue>, viewportWidth: Double, scale: Double): String? =
        chosen(props, NNMediaEnv(viewportWidth, scale = scale))

    /** The same against the whole media environment (`sizes`' media conditions read every feature NNMediaQuery knows). */
    fun chosen(props: Map<String, NNValue>, env: NNMediaEnv): String? = candidate(props, env)?.first

    /** The candidate and its density (HTML's current pixel density: `naturalWidth` is the picture's width / it). */
    fun candidate(props: Map<String, NNValue>, env: NNMediaEnv): Pair<String, Double>? {
        val scale = env.scale
        val src = props["src"]?.string ?: props["src"]?.obj?.get("src")?.string
        val srcset = (props["srcSet"] ?: props["srcset"])?.string ?: return src?.let { it to 1.0 }
        val all = ArrayList<Pair<String, Double>>()
        var hasWidth = false
        val size = sourceSize(props["sizes"]?.string, env)
        for (c in candidates(srcset)) {
            if (c.width != null) { hasWidth = true; all.add(c.url to c.width / size) } else all.add(c.url to (c.density ?: 1.0))
        }
        if (!src.isNullOrEmpty() && !hasWidth && all.none { it.second == 1.0 }) all.add(src to 1.0)
        if (all.isEmpty()) return src?.let { it to 1.0 }
        val sorted = ArrayList<Pair<String, Double>>()
        for (c in all.sortedBy { it.second }) if (sorted.none { it.second == c.second }) sorted.add(c)
        return sorted.firstOrNull { it.second >= scale } ?: sorted.last()
    }

    /** The `url` of an optimizer URL (`<path>?url=%2Fshop%2Fphone.png&w=828&q=75`) when it is root-relative: the file the
     *  bundle may have in its `public/`. Not an SVG file without `dangerouslyAllowSVG`: the optimizer answers it with a 400. */
    fun optimizedLocalPath(src: String, path: String, allowSVG: Boolean): String? {
        if (!src.startsWith("$path?")) return null
        for (pair in src.substring(path.length + 1).split('&')) {
            if (!pair.startsWith("url=")) continue
            val url = try { java.net.URLDecoder.decode(pair.substring(4).replace("+", "%2B"), "UTF-8") } catch (e: IllegalArgumentException) { return null }
            if (!allowSVG && url.substringBefore('#').substringBefore('?').endsWith(".svg")) return null
            return if (url.startsWith("/") && !url.startsWith("//")) url else null
        }
        return null
    }

    data class Candidate(val url: String, val width: Double?, val density: Double?)

    /** `srcset`'s image candidate strings (HTML: a URL, then descriptors up to the next comma). */
    fun candidates(srcset: String): List<Candidate> {
        val out = ArrayList<Candidate>()
        val s = srcset
        var i = 0
        fun space(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000C'
        while (i < s.length) {
            while (i < s.length && (space(s[i]) || s[i] == ',')) i++
            val start = i
            while (i < s.length && !space(s[i])) i++
            var url = s.substring(start, i)
            if (url.isEmpty()) break
            var descriptors = ""
            if (url.endsWith(",")) {
                url = url.trimEnd(',')
            } else {
                val from = i
                var depth = 0
                while (i < s.length && !(s[i] == ',' && depth == 0)) { if (s[i] == '(') depth++ else if (s[i] == ')') depth--; i++ }
                descriptors = s.substring(from, i)
            }
            var width: Double? = null
            var density: Double? = null
            for (d in descriptors.split(Regex("\\s+")).filter { it.isNotEmpty() }) {
                if (d.endsWith("w")) d.dropLast(1).toDoubleOrNull()?.takeIf { it > 0 }?.let { width = it }
                else if (d.endsWith("x")) d.dropLast(1).toDoubleOrNull()?.takeIf { it > 0 }?.let { density = it }
            }
            if (url.isNotEmpty()) out.add(Candidate(url, width, density))
        }
        return out
    }

    /** `sizes`: the length of the first entry whose media condition matches (NNMediaQuery), in CSS px; entries it cannot
     *  read are skipped, as browsers do; 100vw without one. */
    fun sourceSize(sizes: String?, env: NNMediaEnv): Double {
        val viewportWidth = env.width
        if (sizes == null) return viewportWidth
        for (entry in sizes.split(',')) {
            val e = entry.trim().lowercase()
            val close = e.lastIndexOf(')')
            val condition = if (close >= 0) e.substring(0, close + 1) else ""
            val lengthText = if (close >= 0) e.substring(close + 1) else e
            val length = cssLength(lengthText.trim(), viewportWidth) ?: continue
            if (condition.isEmpty() || NNMediaQuery.matches(condition, env)) return length
        }
        return viewportWidth
    }

    /** HTML's source selection for an `<img>` in a `<picture>` (§4.8.4.3.4, "update the source set"): the `<source>`
     *  siblings before it, in order; the first with a `srcset` that has candidates, whose `media` matches (NNMediaQuery)
     *  and whose `type` the platform decodes (`decodes`: a MIME type's essence, lowercased) gives the img its `srcset` and
     *  `sizes`, and the img's own `src` is not a candidate then. null: the img's own attributes. iOS's twin. */
    fun pictureSource(sources: List<Map<String, NNValue>>, env: NNMediaEnv, decodes: (String) -> Boolean): Map<String, NNValue>? {
        for (s in sources) {
            val srcset = (s["srcSet"] ?: s["srcset"])?.string ?: continue
            if (candidates(srcset).isEmpty()) continue
            val media = s["media"]?.string
            if (media != null && !NNMediaQuery.matches(media, env)) continue
            val type = s["type"]?.string
            if (type != null) {
                val essence = type.split(';', limit = 2)[0].trim().lowercase()
                if (essence.isNotEmpty() && !decodes(essence)) continue
            }
            val out = linkedMapOf<String, NNValue>("srcSet" to NNValue.Str(srcset))
            s["sizes"]?.string?.let { out["sizes"] = NNValue.Str(it) }
            return out
        }
        return null
    }

    private fun cssLength(s: String, vw: Double): Double? {
        for ((unit, scale) in listOf("px" to 1.0, "vw" to vw / 100, "rem" to 16.0, "em" to 16.0)) {
            if (s.endsWith(unit)) return s.dropLast(unit.length).toDoubleOrNull()?.let { it * scale }
        }
        return if (s == "0") 0.0 else null
    }

    /** Next's default loader (image-loader.js): a root-relative src's `dpl` (the deployment id Next puts on a static
     *  import's URL, `/_next/static/media/a.jpg?dpl=…`) leaves the src, which keeps its other parameters as
     *  URLSearchParams writes them, and ends the optimizer URL as `&dpl=…`; an immutable asset's src stays whole. Next's
     *  optimizer refuses a `url` whose query holds `dpl` ("url" parameter is not allowed: Edge's investor photos, a
     *  blank card with its alt text, edge-blockers-8-12). A src without one gets no `&dpl=` natively (the server's
     *  NEXT_DEPLOYMENT_ID; a pinned app's requests carry `x-deployment-id`). */
    private fun deployment(src: String): Pair<String, String?> {
        val q = src.indexOf('?')
        if (!src.startsWith("/") || src.startsWith("//") || src.contains("/_next/static/immutable") || q < 0) return src to null
        val params = src.substring(q + 1).split('&').filter { it.isNotEmpty() }.map {
            val eq = it.indexOf('=')
            if (eq < 0) formDecode(it) to "" else formDecode(it.substring(0, eq)) to formDecode(it.substring(eq + 1))
        }
        val dpl = params.firstOrNull { it.first == "dpl" }?.second
        if (dpl.isNullOrEmpty()) return src to null
        val rest = params.filter { it.first != "dpl" }.joinToString("&") { formEncode(it.first) + "=" + formEncode(it.second) }
        return src.substring(0, q) + (if (rest.isEmpty()) "" else "?$rest") to dpl
    }

    /** application/x-www-form-urlencoded parsing of one name or value: `+` a space, then percent-decoding (an invalid
     *  `%` stays), as UTF-8. */
    private fun formDecode(s: String): String {
        val b = s.toByteArray(Charsets.UTF_8)
        val out = java.io.ByteArrayOutputStream()
        var i = 0
        while (i < b.size) {
            val hi = if (b[i] == '%'.code.toByte() && i + 2 < b.size) Character.digit(b[i + 1].toInt(), 16) else -1
            val lo = if (hi >= 0) Character.digit(b[i + 2].toInt(), 16) else -1
            if (lo >= 0) { out.write(hi * 16 + lo); i += 3 } else { out.write(if (b[i] == '+'.code.toByte()) ' '.code else b[i].toInt()); i++ }
        }
        return String(out.toByteArray(), Charsets.UTF_8)
    }

    /** URLSearchParams' serializer: `*-._` and ASCII alphanumerics kept, a space `+`, the rest percent-encoded UTF-8. */
    private fun formEncode(s: String): String {
        val out = StringBuilder()
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val c = b.toInt() and 0xff
            when {
                c < 128 && (c.toChar().isLetterOrDigit() || c.toChar() in "*-._") -> out.append(c.toChar())
                c == 0x20 -> out.append('+')
                else -> out.append('%').append("%02X".format(c))
            }
        }
        return out.toString()
    }

    /** JavaScript's encodeURIComponent. */
    fun encodeURIComponent(s: String): String {
        val keep = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()"
        val out = StringBuilder()
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val c = (b.toInt() and 0xff).toChar()
            if (c.code < 128 && keep.indexOf(c) >= 0) out.append(c) else out.append('%').append("%02X".format(b.toInt() and 0xff))
        }
        return out.toString()
    }
}

/** What media queries are evaluated against: the viewport (CSS px), the screen's scale and the preferences
 *  (NNDocument builds it from its NNStyleEnv). iOS's twin: Model/NNImageSource.swift NNMediaEnv. */
data class NNMediaEnv(
    val width: Double, val height: Double = 0.0, val scale: Double = 1.0, val dark: Boolean = false, val canHover: Boolean = false,
    val reduceMotion: Boolean = false, val contrastMore: Boolean = false, val reduceTransparency: Boolean = false,
)

/** A media query list as a browser evaluates it (Media Queries 4/5: `<source media>`, `sizes` conditions): queries joined
 *  by commas (one matching is enough), `only`/`not` and a media type (`all`, `screen`; `print` and others match nothing),
 *  conditions joined by `and` / `or`, `not`, nesting, plain, `min-`/`max-` and range features. A feature it does not know,
 *  or a value it cannot read, is unknown: false, also under `not` (Media Queries 4 §3.2), and so is a query it cannot
 *  parse. The twin of ios/Runtime/Model/NNImageSource.swift NNMediaQuery (same features, same vectors). */
object NNMediaQuery {
    fun matches(list: String, env: NNMediaEnv): Boolean {
        val text = list.lowercase()
        if (text.isBlank()) return true
        val parts = ArrayList<String>()
        var depth = 0
        var start = 0
        for (i in text.indices) {
            when (text[i]) {
                '(' -> depth++
                ')' -> depth--
                ',' -> if (depth == 0) { parts.add(text.substring(start, i)); start = i + 1 }
            }
        }
        parts.add(text.substring(start))
        return parts.any { query(it, env) == true }
    }

    private fun tokens(s: String): List<String> {
        val out = ArrayList<String>()
        val cur = StringBuilder()
        for (ch in s) {
            if (ch == '(' || ch == ')' || ch.isWhitespace()) {
                if (cur.isNotEmpty()) { out.add(cur.toString()); cur.setLength(0) }
                if (!ch.isWhitespace()) out.add(ch.toString())
            } else cur.append(ch)
        }
        if (cur.isNotEmpty()) out.add(cur.toString())
        return out
    }

    private class Cursor(val t: List<String>) {
        var i = 0
        val first: String? get() = t.getOrNull(i)
        val second: String? get() = t.getOrNull(i + 1)
        val isEmpty get() = i >= t.size
        fun next() { i++ }
    }

    /** A parsed condition's value: `known` null when it is unknown. */
    private class Value(val known: Boolean?)

    private fun query(q: String, env: NNMediaEnv): Boolean? {
        val t = Cursor(tokens(q))
        if (t.isEmpty) return null
        if (t.first != "(" && t.first != "not" || (t.first == "not" && t.second != "(")) {
            var negate = false
            if (t.first == "only") t.next() else if (t.first == "not") { negate = true; t.next() }
            val type = t.first ?: return null
            if (type == "(") return null
            t.next()
            var ok: Boolean? = type == "all" || type == "screen"
            if (!t.isEmpty) {
                if (t.first != "and") return null
                t.next()
                val c = condition(t, env, false) ?: return null
                if (!t.isEmpty) return null
                ok = and(ok, c.known)
            }
            return if (negate) ok?.not() else ok
        }
        val c = condition(t, env, true) ?: return null
        return if (t.isEmpty) c.known else null
    }

    private fun and(a: Boolean?, b: Boolean?): Boolean? = if (a == false || b == false) false else if (a == null || b == null) null else true
    private fun or(a: Boolean?, b: Boolean?): Boolean? = if (a == true || b == true) true else if (a == null || b == null) null else false

    private fun condition(t: Cursor, env: NNMediaEnv, allowOr: Boolean): Value? {
        if (t.first == "not") {
            t.next()
            return inParens(t, env)?.let { Value(it.known?.not()) }
        }
        var v = (inParens(t, env) ?: return null).known
        val joiner = t.first
        if (joiner == "and" || (joiner == "or" && allowOr)) {
            while (t.first == joiner) {
                t.next()
                val next = inParens(t, env) ?: return null
                v = if (joiner == "and") and(v, next.known) else or(v, next.known)
            }
        }
        return if (t.first == "and" || t.first == "or") null else Value(v)
    }

    private fun inParens(t: Cursor, env: NNMediaEnv): Value? {
        if (t.first != "(") return null
        t.next()
        if (t.first == "(" || t.first == "not") {
            val c = condition(t, env, true) ?: return null
            if (t.first != ")") return null
            t.next()
            return c
        }
        val inner = ArrayList<String>()
        var depth = 0
        while (!t.isEmpty) {
            val x = t.first!!
            t.next()
            if (x == "(") depth++ else if (x == ")") { if (depth == 0) return Value(feature(inner.joinToString(" "), env)); depth-- }
            inner.add(x)
        }
        return null
    }

    /** A media feature: `name`, `name: value`, or a range. null: unknown. */
    fun feature(text: String, env: NNMediaEnv): Boolean? {
        val s = text.replace(" ", "")
        val colon = s.indexOf(':')
        if (colon >= 0) {
            var name = s.substring(0, colon)
            val value = s.substring(colon + 1)
            if (name.startsWith("-webkit-")) name = name.substring(8) // -webkit-min-device-pixel-ratio
            var op = "="
            if (name.startsWith("min-")) { op = ">="; name = name.substring(4) } else if (name.startsWith("max-")) { op = "<="; name = name.substring(4) }
            if (op != "=" || numeric(name)) return compare(name, op, value, env)
            return discrete(name, value.lowercase(), env)
        }
        val ops = listOf(">=", "<=", ">", "<", "=")
        val pieces = ArrayList<String>()
        val cur = StringBuilder()
        var i = 0
        while (i < s.length) {
            val o = ops.firstOrNull { s.startsWith(it, i) }
            if (o != null) { pieces.add(cur.toString()); pieces.add(o); cur.setLength(0); i += o.length } else { cur.append(s[i]); i++ }
        }
        pieces.add(cur.toString())
        if (pieces.size == 1) return discrete(s, null, env)
        val flip = mapOf("<" to ">", ">" to "<", "<=" to ">=", ">=" to "<=", "=" to "=")
        if (pieces.size == 3) {
            if (numeric(pieces[0])) return compare(pieces[0], pieces[1], pieces[2], env)
            if (numeric(pieces[2])) return compare(pieces[2], flip[pieces[1]]!!, pieces[0], env)
            return null
        }
        if (pieces.size == 5 && numeric(pieces[2]) && pieces[1] != "=" && pieces[3] != "=") {
            return and(compare(pieces[2], flip[pieces[1]]!!, pieces[0], env), compare(pieces[2], pieces[3], pieces[4], env))
        }
        return null
    }

    private fun numeric(name: String) =
        name in setOf("width", "height", "aspect-ratio", "resolution", "device-pixel-ratio", "color", "monochrome", "device-width", "device-height")

    private fun compare(name: String, op: String, value: String, env: NNMediaEnv): Boolean? {
        val actual: Double
        val wanted: Double?
        when (name) {
            "width", "device-width" -> { actual = env.width; wanted = length(value, env) }
            "height", "device-height" -> { actual = env.height; wanted = length(value, env) }
            "aspect-ratio" -> {
                actual = if (env.height > 0) env.width / env.height else 0.0
                val p = value.split('/').map { it.toDoubleOrNull() }
                wanted = if (p.size == 2) { val a = p[0]; val b = p[1]; if (a != null && b != null && b > 0) a / b else null } else if (p.size == 1) p[0] else null
            }
            "resolution" -> {
                actual = env.scale
                wanted = listOf("dppx" to 1.0, "dpcm" to 2.54 / 96, "dpi" to 1.0 / 96, "x" to 1.0).firstOrNull { value.endsWith(it.first) }
                    ?.let { u -> value.dropLast(u.first.length).toDoubleOrNull()?.let { it * u.second } }
            }
            "device-pixel-ratio" -> { actual = env.scale; wanted = value.toDoubleOrNull() }
            "color" -> { actual = 8.0; wanted = value.toDoubleOrNull() }
            "monochrome" -> { actual = 0.0; wanted = value.toDoubleOrNull() }
            else -> return null
        }
        val w = wanted ?: return null
        val eps = 1e-9
        return when (op) {
            ">=" -> actual >= w - eps
            "<=" -> actual <= w + eps
            ">" -> actual > w + eps
            "<" -> actual < w - eps
            else -> kotlin.math.abs(actual - w) <= eps
        }
    }

    private val known = mapOf(
        "orientation" to setOf("portrait", "landscape"), "prefers-color-scheme" to setOf("light", "dark"),
        "prefers-reduced-motion" to setOf("no-preference", "reduce"), "prefers-contrast" to setOf("no-preference", "more", "less", "custom"),
        "prefers-reduced-transparency" to setOf("no-preference", "reduce"), "hover" to setOf("none", "hover"), "any-hover" to setOf("none", "hover"),
        "pointer" to setOf("none", "coarse", "fine"), "any-pointer" to setOf("none", "coarse", "fine"), "scripting" to setOf("none", "initial-only", "enabled"),
        "update" to setOf("none", "slow", "fast"), "forced-colors" to setOf("none", "active"), "inverted-colors" to setOf("none", "inverted"),
        "dynamic-range" to setOf("standard", "high"), "video-dynamic-range" to setOf("standard", "high"),
    )

    /** Discrete features; `value` null: the boolean context (true unless the feature's value is its "none" one). */
    private fun discrete(name: String, value: String?, env: NNMediaEnv): Boolean? {
        val current: String
        val none: String?
        when (name) {
            "width", "height", "aspect-ratio", "resolution", "device-pixel-ratio", "device-width", "device-height", "color" ->
                return if (value == null) true else null
            "monochrome" -> return if (value == null) false else null
            "orientation" -> { current = if (env.width > env.height) "landscape" else "portrait"; none = null }
            "prefers-color-scheme" -> { current = if (env.dark) "dark" else "light"; none = null }
            "prefers-reduced-motion" -> { current = if (env.reduceMotion) "reduce" else "no-preference"; none = "no-preference" }
            "prefers-contrast" -> { current = if (env.contrastMore) "more" else "no-preference"; none = "no-preference" }
            "prefers-reduced-transparency" -> { current = if (env.reduceTransparency) "reduce" else "no-preference"; none = "no-preference" }
            "hover", "any-hover" -> { current = if (env.canHover) "hover" else "none"; none = "none" }
            "pointer", "any-pointer" -> { current = if (env.canHover) "fine" else "coarse"; none = "none" }
            "grid" -> return if (value == null) false else if (value == "0") true else if (value == "1") false else null
            "scripting" -> { current = "enabled"; none = "none" }
            "update" -> { current = "fast"; none = "none" }
            "forced-colors", "inverted-colors" -> { current = "none"; none = "none" }
            "dynamic-range", "video-dynamic-range" -> { current = "standard"; none = null }
            // the gamut the views draw in covers the one asked for: sRGB (render/NNColors.kt clips P3, as Chrome answers
            // on that surface; the iOS twin draws Display P3)
            "color-gamut" -> return when (value) { null, "srgb" -> true; "p3", "rec2020" -> false; else -> null }
            else -> return null
        }
        if (value == null) return if (none != null) current != none else true
        if (known[name]?.contains(value) != true) return null
        return value == current
    }

    private fun length(s: String, env: NNMediaEnv): Double? {
        if (s == "0") return 0.0
        val units = listOf("px" to 1.0, "rem" to 16.0, "em" to 16.0, "vw" to env.width / 100, "vh" to env.height / 100,
            "cm" to 96 / 2.54, "mm" to 96 / 25.4, "q" to 96 / 101.6, "in" to 96.0, "pt" to 4.0 / 3, "pc" to 16.0)
        for ((unit, scale) in units) if (s.endsWith(unit)) return s.dropLast(unit.length).toDoubleOrNull()?.let { it * scale }
        return null
    }
}

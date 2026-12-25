// The launch screen's last render (SPEC §4.4 "Launch snapshot", next-native.config.json `launchSnapshot: true`): the
// launch route's client components show what they last rendered in the first frame, before JavaScript; each island's
// first commit replaces it, and the CSS animations of what it commits continue from that frame's clock. Kept 5 s after
// the islands first mount and when the activity pauses (Recents) or stops. Only plain elements (overlays, toasters and dialogs
// left out; no other `nn-*` primitive, media or frame, no island with server children); `$` props, `autoFocus` and a password field's value are left out. One
// file (cacheDir/next-native/launch-snapshot), the deployment's and route's. iOS twin: JS/NNLaunchSnapshot.swift (the
// same file format: `MAGIC`). nn-core.
package dev.nextnative.js

import dev.nextnative.app.NNBundle
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.model.NNValue
import java.io.File
import java.util.IdentityHashMap

object NNLaunchSnapshot {
    /** cacheDir/next-native (NNLaunch.start). */
    @Volatile var dir: File? = null

    /** `nn-launch-snapshot 1`, the deployment's key and the route, then a line per top-level island of the screen in
     *  document order: its client reference (`<id>#<export>`), a tab and its render as one flat JSON array in tree order
     *  (an element `1, tag, props, child count`, then its children; a text `2, text`), or `-` (refused). */
    private const val MAGIC = "nn-launch-snapshot 1"
    private fun file() = dir?.let { File(it, "launch-snapshot") }
    /** Left out (out of flow, presented by native or not drawn) and refused (in flow: the island keeps nothing). */
    private val DROPPED = setOf("nn-overlay", "nn-toaster", "dialog", "script", "template")
    private val UNKEPT = setOf("video", "audio", "iframe", "canvas", "object", "embed")
    private fun shown(el: NNElement) = el.children.filter { !it.isHidden && it.tag !in DROPPED }

    /** The placeholders the launch filled (consumed by their island's first mount: `take`), the first frame's clock
     *  (System.nanoTime) and whether the process's first render was offered one. */
    private val filled = IdentityHashMap<NNElement, Unit>()
    private var clock = -1L
    private var offered = false
    /** How many islands the launch's first frame showed kept (the launch timings' `snapshotIslands`). */
    @Volatile var shown = 0

    private fun enabled(bundle: NNBundle, route: String) =
        bundle.manifest["launchSnapshot"] == true && bundle.key != null && route == bundle.initialRoute

    private fun ref(el: NNElement) = el.island?.let { "${it.client.id}#${it.client.exportName}" }

    // ---- keep

    /** The top-level islands of the launch screen (`root`, a `bundle` running `route` = its initial route) as rendered now.
     *  When the launch screen shows another route by then (an in-place segment navigation) the file goes: the launch
     *  page's render is not at hand and an older one may show another state (as iOS). */
    fun keep(root: NNElement?, bundle: NNBundle, route: String) {
        val f = file() ?: return
        if (bundle.manifest["launchSnapshot"] == true && route != bundle.initialRoute) { f.delete(); return }
        if (!enabled(bundle, route) || root == null) return
        val out = text(NNIslandScreen.islands(root), bundle.key ?: return, route)
        try {
            f.parentFile?.mkdirs()
            val tmp = File(f.path + ".tmp")
            tmp.writeText(out)
            if (!tmp.renameTo(f)) tmp.delete()
        } catch (e: Exception) {}
    }

    /** The launch screen's render (NNIslands.keepLaunchRender). Null (its screen was freed) or parked (another tab or a
     *  pushed page on screen, NNIslands.parkScreen: its effects cleaned up, what it shows is not re-rendered and an older
     *  state, as iOS's parked page): the file goes, so the next launch shows none. */
    fun keep(s: NNIslandScreen?) {
        if (s == null || s.parkedDepth != null) { file()?.delete(); return }
        keep(s.screen.document.root, s.screen.bundle, s.screen.route)
    }

    /** The file for `islands` (a screen's top-level placeholders, document order) of deployment `key` at `route`. */
    fun text(islands: List<NNElement>, key: String, route: String): String {
        val out = StringBuilder("$MAGIC\n$key\n$route\n")
        for (el in islands) {
            val r = ref(el) ?: continue
            val tree = StringBuilder()
            val kept = el.island?.children?.isEmpty() == true && write(el, tree)
            out.append(r).append('\t').append(if (kept) "[$tree]" else "-").append('\n')
        }
        return out.toString()
    }

    /** `el`'s shown children in tree order (`MAGIC`), or false when one cannot be kept. */
    private fun write(el: NNElement, out: StringBuilder): Boolean {
        for (c in shown(el)) {
            if (out.isNotEmpty()) out.append(',')
            if (c.tag == NNElement.TEXT_TAG) { out.append("2,"); NNJSONWriter.write(out, c.text ?: ""); continue }
            if (c.tag.startsWith("nn-") || c.tag in UNKEPT || c.props.containsKey("data-nn-primitive")) return false
            val props = LinkedHashMap<String, Any?>()
            val password = c.props["type"]?.string == "password"
            for ((k, v) in c.props) {
                if (k.startsWith("$") || k == "autoFocus" || k == "dangerouslySetInnerHTML" || v == NNValue.Undefined) continue
                if (password && (k == "value" || k == "defaultValue")) continue
                props[k] = plain(v) ?: return false
            }
            out.append("1,"); NNJSONWriter.write(out, c.tag); out.append(','); NNJSONWriter.write(out, props)
            out.append(',').append(shown(c).size)
            if (!write(c, out)) return false
        }
        return true
    }

    /** A plain value as NNJSONWriter writes it (`undefined` as the islands' marker, as iOS's NNPropsJSON.plain); null for
     *  what a prop of an island element never holds (nodes, tagged). */
    private fun plain(v: NNValue): Any? = when (v) {
        NNValue.Null -> NNRawJSON("null")
        NNValue.Undefined -> "\$undefined"
        is NNValue.Bool -> v.value
        is NNValue.Number -> v.value
        is NNValue.Str -> v.value
        is NNValue.Arr -> v.items.map { plain(it) ?: return null }
        is NNValue.Obj -> LinkedHashMap<String, Any?>().also { m -> for ((k, x) in v.members) m[k] = plain(x) ?: return null }
        else -> null
    }

    // ---- show

    /** The process's first render of the launch screen, before its first layout: fills `islands` (its top-level
     *  placeholders, document order) with the kept render when it is this deployment's and route's. Returns how many it filled. */
    fun show(islands: List<NNElement>, document: NNDocument, bundle: NNBundle, route: String): Int {
        if (offered) return 0
        offered = true
        if (!enabled(bundle, route)) return 0
        val text = try { file()?.takeIf { it.exists() }?.readText() } catch (e: Exception) { null } ?: return 0
        return fill(islands, document, text, bundle.key ?: return 0, route)
    }

    /** Fills `islands` from a file's `text` when it is `key`'s and `route`'s: each placeholder takes the kept render of
     *  the same client reference at the same occurrence (the second `Card` the second kept `Card`'s). Returns how many. */
    fun fill(islands: List<NNElement>, document: NNDocument, text: String, key: String, route: String): Int {
        val lines = text.split('\n')
        if (lines.size < 3 || lines[0] != MAGIC || lines[1] != key || lines[2] != route) return 0
        val kept = HashMap<String, MutableList<String?>>() // client reference -> its kept trees in document order (null: refused)
        for (line in lines.drop(3)) {
            val tab = line.indexOf('\t').takeIf { it >= 0 } ?: continue
            val tree = line.substring(tab + 1)
            kept.getOrPut(line.substring(0, tab)) { ArrayList() }.add(if (tree == "-") null else tree)
        }
        val seen = HashMap<String, Int>()
        var count = 0
        for (el in islands) {
            val ref = ref(el) ?: continue
            val k = seen[ref] ?: 0
            seen[ref] = k + 1
            val tree = kept[ref]?.getOrNull(k) ?: continue
            if (el.island?.children?.isEmpty() != true || el.children.isNotEmpty()) continue
            try {
                val r = NNOpReader(tree.toByteArray())
                if (!r.open()) continue
                while (r.more()) append(r, el, document)
            } catch (e: Exception) {
                for (c in el.children.toList()) document.remove(c) // undecodable: nothing of it shows
                continue
            }
            filled[el] = Unit
            count += 1
        }
        if (count > 0) clock = System.nanoTime()
        shown += count
        return count
    }

    private fun append(r: NNOpReader, parent: NNElement, document: NNDocument) {
        when (r.int()) {
            2 -> document.append(document.createText(r.string() ?: ""), parent)
            1 -> {
                val e = document.createElement(r.string() ?: "div", r.props())
                document.append(e, parent)
                repeat(r.int()) { append(r, e, document) }
            }
            else -> throw NNOpReader.Malformed("launch snapshot")
        }
    }

    /** Before `el`'s island mounts: the kept render goes (its first commit replaces it in the same flush). The first
     *  frame's clock when `el` showed one, else -1: the CSS animations of the elements that commit start at it
     *  (NNDocument.animationClock). */
    fun take(el: NNElement, document: NNDocument): Long {
        if (filled.remove(el) == null) return -1
        for (c in el.children.toList()) document.remove(c)
        return clock
    }
}

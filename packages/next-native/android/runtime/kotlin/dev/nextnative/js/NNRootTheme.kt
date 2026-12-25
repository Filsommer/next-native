// What scripts put on <html> (its class, attributes and style: a theme, a font choice), kept for the next launch's first
// frame: a browser runs the document's theme script before its first paint, JavaScript starts after the first frame here
//. The launch's first render takes the last values; the launch's scripts write them
// again, and one no script wrote by the time the launch screen's islands mounted is removed. A launch screen that runs no
// JavaScript shows none of them. One file (cacheDir), the deployment's: another deployment's launch (and `next dev`) starts
// plain. iOS twin: JS/NNRootTheme.swift (the same file). nn-core.
package dev.nextnative.js

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.model.NNHeadItem
import java.io.File

object NNRootTheme {
    /** cacheDir/next-native/root-theme: the deployment's key, then each attribute (NNDocument.setRootTheme's) and its
     *  value, NUL-separated. */
    private fun file() = NNLaunchSnapshot.dir?.let { File(it, "root-theme") }
    private var key: String? = null
    private var restored = false
    private val kept = LinkedHashMap<String, String>()
    /** Restored attributes no script has written in this launch. */
    private val unset = HashSet<String>()

    /** Before the process's first render. */
    fun restore(bundleKey: String?) {
        if (restored) return
        restored = true
        key = bundleKey
        val parts = try { file()?.takeIf { it.exists() }?.readText()?.split('\u0000') } catch (e: Exception) { null } ?: return
        if (key == null || parts[0] != key) return
        for (i in 1 until parts.size - 1 step 2) kept[parts[i]] = parts[i + 1]
        unset.addAll(kept.keys)
        show(true)
    }

    /** The launch screen was rendered, before its first layout: whether its JavaScript runs (client components, or scripts
     *  its document holds). Without any, nothing would write the state again: as in a browser, none is on <html> (the file
     *  keeps it for a launch that runs some). */
    fun launchRuns(islands: List<NNElement>, head: List<NNHeadItem>) = show(islands.isNotEmpty() || NNHeadItem.runsScripts(head))

    /** Puts the restored values on <html>, or takes them off (no script's write). */
    private fun show(on: Boolean) {
        showing = true
        for (a in unset) NNDocument.setRootTheme(a, if (on) kept[a] ?: "" else "")
        showing = false
    }
    private var showing = false

    /** A script set `attribute` (NNDocument.setRootTheme); <body>'s state and custom properties are not kept. */
    fun set(attribute: String, value: String) {
        val key = key ?: return
        if (showing || attribute.startsWith("body")) return
        unset.remove(attribute)
        val new = value.ifEmpty { null }
        if (kept[attribute] == new) return
        if (new == null) kept.remove(attribute) else kept[attribute] = new
        val f = file() ?: return
        try {
            if (kept.isEmpty()) { f.delete(); return }
            f.parentFile?.mkdirs()
            val tmp = File(f.path + ".tmp")
            tmp.writeText((listOf(key) + kept.flatMap { listOf(it.key, it.value) }).joinToString("\u0000"))
            if (!tmp.renameTo(f)) tmp.delete()
        } catch (e: Exception) {}
    }

    /** The launch's scripts ran: what none of them wrote goes. */
    fun settle() {
        for (a in unset.toList()) NNDocument.setRootTheme(a, "")
    }

    /** Tests: a new process. */
    fun reset() { restored = false; key = null; kept.clear(); unset.clear() }
}

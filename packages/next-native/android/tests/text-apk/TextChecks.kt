// Android text checks that need ART (real fonts): run.sh builds them into a minimal APK of the tree's runtime
// (apk.mjs) and starts this activity; each check logs under NNTextChecks, then "done <failures>".

package dev.nextnative.tests.text

import android.app.Activity
import android.os.Bundle
import android.util.Log
import checkIntlCompatibility
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

class TextChecksActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Thread {
            val log = { s: String -> Log.i("NNTextChecks", s); Unit }
            try {
                val failures = breakSpacesLines(log) + blendText(log) + nestedPre(log)
                // app_process can use ICU APIs that Android blocks for installed apps targeting this SDK.
                checkIntlCompatibility(log)
                log("done $failures")
            } catch (e: Throwable) {
                log("error $e"); e.stackTrace.take(20).forEach { log("  at $it") }
            }
            runOnUiThread { finish() }
        }.start()
    }
}

// Same scroll extents as the Swift DOM test. Android's system fonts require ART.
private fun nestedPre(log: (String) -> Unit): Int {
    val table = NNStyleTable("""{"v":1,"rem":16,"inherited":["whiteSpace"],
      "tags":{"div":[[1,"",{"display":"block"}]],"pre":[[1,"",{"display":"block","whiteSpace":"pre"}]]},"classes":{}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(false, 402.0, 874.0))
    d.schedule = {}
    val root = d.createElement("div", emptyMap())
    fun port(overflow: String, pad: Double): NNElement {
        val outer = d.createElement("div", mapOf("style" to NNValue.Obj(mapOf("width" to NNValue.Number(120.0), "overflowX" to NNValue.Str("auto")))))
        val panel = d.createElement("div", mapOf("style" to NNValue.Obj(mapOf("overflowX" to NNValue.Str(overflow),
            "paddingLeft" to NNValue.Number(pad), "paddingRight" to NNValue.Number(pad)))))
        val pre = d.createElement("pre", emptyMap())
        d.append(d.createText("npx shadcn@latest add accordion alert-dialog navigation-menu END!"), pre)
        d.append(pre, panel); d.append(panel, outer); d.append(outer, root)
        return outer
    }
    val rows = listOf(port("visible", 0.0), port("visible", 16.0), port("hidden", 0.0), port("auto", 0.0))
    d.setRoot(root); d.flush()
    val w = rows.map { it.box?.contentExtent?.get(0) ?: -1f }
    val ok = w[0] > 300 && kotlin.math.abs(w[1] - w[0] - 16) < 1 && w[2] == 120f && w[3] == 120f
    log("nested pre scroll extent $w: $ok")
    return if (ok) 0 else 1
}

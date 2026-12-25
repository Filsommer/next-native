// A cross-check for the headless Chromium reference (tests/web-reference.mjs): the same page in the emulator's
// Android System WebView, which is Chrome's Blink on Android (Android's fonts and font fallback, its device scale
// factor, `prefers-color-scheme` from the system night mode) without Chrome's first-run screens. The WebView fills the
// same viewport as the native shell (the window minus the system bars). After load it writes, into the app's external
// files dir: webref.json (every element's box, CSS px, document coordinates: the format frame-compare.mjs reads) and
// webref.png (the whole document, drawn by WebView with enableSlowWholeDocumentDraw).
//
//   adb reverse tcp:3880 tcp:3880 && adb shell am start -n dev.nextnative.webref/.WebRefActivity --es url http://localhost:3880/
// Built by tests/webview-reference/build.mjs (build-direct.mjs's Gradle-free pipeline, debug config: cleartext to localhost).

package dev.nextnative.webref

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import java.io.File

class WebRefActivity : Activity() {
    private lateinit var web: WebView
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        WebView.enableSlowWholeDocumentDraw() // before the first WebView: draw() renders the whole document
        super.onCreate(savedInstanceState)
        val root = FrameLayout(this)
        web = WebView(this)
        web.settings.javaScriptEnabled = true
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.setOnApplyWindowInsetsListener { v, insets ->
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            // consumed: the WebView sees no insets, so env(safe-area-inset-*) is 0 as in the native shell (and on iOS),
            // whose viewport already excludes the system bars
            WindowInsets.CONSUMED
        }
        setContentView(root)
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) {
                main.postDelayed({ dump() }, 2500) // fonts, images and hydration
            }
        }
        web.loadUrl(intent?.getStringExtra("url") ?: "http://localhost:3880/")
    }

    private fun dump() {
        val js = """(() => {
            const list = [];
            const walk = (el, depth) => {
              const r = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').slice(0, 40);
              list.push({ tag: el.tagName.toLowerCase(), cls: el.getAttribute('class') ?? '', depth, x: r.x + scrollX, y: r.y + scrollY,
                w: r.width, h: r.height, display: cs.display, font: cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily.split(',')[0], text });
              for (const c of el.children) walk(c, depth + 1);
            };
            walk(document.body, 0);
            return JSON.stringify({ contentHeight: document.documentElement.scrollHeight, devicePixelRatio, innerWidth, innerHeight, boxes: list });
          })()"""
        web.evaluateJavascript(js) { result ->
            val dir = getExternalFilesDir(null) ?: filesDir
            // evaluateJavascript returns the string JSON-encoded
            val json = org.json.JSONTokener(result).nextValue() as? String ?: "{}"
            File(dir, "webref.json").writeText(json)
            val heightCss = org.json.JSONObject(json).optDouble("contentHeight", 0.0)
            val w = web.width
            val h = (heightCss * resources.displayMetrics.density).toInt().coerceAtMost(30000)
            if (w > 0 && h > 0) {
                val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                web.draw(Canvas(bmp)) // the whole document (enableSlowWholeDocumentDraw), the viewport unchanged
                File(dir, "webref.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
            }
            Log.i("NNWebRef", "dump: webref.json, webref.png (${w}x$h) in $dir")
        }
    }
}

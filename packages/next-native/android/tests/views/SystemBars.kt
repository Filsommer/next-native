// Run on either side of the API 30 boundary with views.sh. Construct real platform insets
// so an Android 10 device also catches accidental use of the typed window APIs.
import android.graphics.Insets
import android.os.Build
import android.view.View
import android.view.WindowInsets
import dev.nextnative.forms.documentContent
import dev.nextnative.app.NNSystemBars

@Suppress("DEPRECATION")
private fun sampleInsets(bars: Insets, keyboard: Int): WindowInsets {
    val builder = WindowInsets.Builder()
    if (Build.VERSION.SDK_INT >= 30) {
        builder.setInsets(WindowInsets.Type.statusBars(), Insets.of(0, bars.top, 0, 0))
        builder.setInsets(WindowInsets.Type.navigationBars(), Insets.of(bars.left, 0, bars.right, bars.bottom))
        builder.setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, keyboard))
    } else {
        builder.setStableInsets(bars)
        builder.setSystemWindowInsets(Insets.of(bars.left, bars.top, bars.right, maxOf(keyboard, bars.bottom)))
    }
    return builder.build()
}

fun main() {
    android.os.Looper.prepareMainLooper()
    // WebView can paint through its padding. The viewport itself must clear the bars.
    val web = View(testControlContext())
    val content = documentContent(web)
    fun exact(n: Int) = View.MeasureSpec.makeMeasureSpec(n, View.MeasureSpec.EXACTLY)
    // Gesture navigation, navigation on the side in landscape, and hardware navigation keys.
    for (bars in listOf(Insets.of(0, 63, 0, 54), Insets.of(0, 42, 114, 0), Insets.NONE)) {
        for (height in listOf(0, 864, 0)) {
            val window = sampleInsets(bars, height)
            content.dispatchApplyWindowInsets(window)
            content.measure(exact(1080), exact(2400))
            content.layout(0, 0, 1080, 2400)
            check(web.left == bars.left && web.top == bars.top && web.right == 1080 - bars.right && web.bottom == 2400 - bars.bottom) {
                "document viewport ${web.left},${web.top}..${web.right},${web.bottom} overlaps $bars"
            }
            val full = Insets.of(bars.left, bars.top, bars.right, maxOf(bars.bottom, height))
            check(NNSystemBars.insets(window) == bars) { "system insets changed with keyboard at $height" }
            check(NNSystemBars.insets(window, cutout = false) == bars)
            check(NNSystemBars.insets(window, keyboard = true) == full)
            check(NNSystemBars.keyboardHeight(window) == height) { "expected keyboard at $height, with bars $bars" }
        }
    }
    println("System bars and keyboard insets passed on API ${Build.VERSION.SDK_INT}")
}

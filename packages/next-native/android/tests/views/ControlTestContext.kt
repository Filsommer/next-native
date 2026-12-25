import android.content.Context
import android.content.ContextWrapper
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import java.io.File

// Shared by the real EditText checks in views.sh. Call after Looper.prepareMainLooper().
internal fun testControlContext(): Context {
    // app_process starts without the zygote's font map. Initialize this process before NNFonts and EditText.
    try {
        Typeface.create(Typeface.SANS_SERIF, 400, false)
    } catch (_: IllegalStateException) {
        // The shell cannot read the font config. Initialize the pending SANS_SERIF from one test font.
        val font = Font.Builder(File("/system/fonts/Roboto-Regular.ttf")).build()
        val family = FontFamily.Builder(font).build()
        val tf = Typeface::class.java
        val make = tf.getDeclaredMethod("createFromFamilies", String::class.java, Array<FontFamily>::class.java)
        make.isAccessible = true
        val roboto = make.invoke(null, "sans-serif", arrayOf(family)) as Typeface
        tf.getMethod("setSystemFontMap", Map::class.java).invoke(null, mapOf("sans-serif" to roboto))
    }
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    // app_process has no registered app for Settings. Leave optional smart selection off in this VM only.
    val flags = Class.forName("android.view.textclassifier.TextClassificationConstants")
    flags.declaredFields.firstOrNull { it.name == "sMemoizedValuesInitialized" }?.apply {
        isAccessible = true
        setBoolean(null, true)
    }
    // AutofillManager would also read DeviceConfig. Neither service participates in focus traversal.
    return object : ContextWrapper(context) {
        override fun getSystemService(name: String): Any? =
            if (name == Context.AUTOFILL_SERVICE) null else super.getSystemService(name)
    }
}

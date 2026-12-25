// The built-in update UIs' views (SPEC §15.1, Q17), the twins of iOS's
// NNReloadPrompt and NNUpdateCard, framework Views in Material 3's baseline colours:
// * NNReloadPrompt "New version — Update": a compact floating pill at the bottom, above the page's bottom bars (a tab
//   bar) and the keyboard, non-modal (only the pill takes touches); hidden under a native sheet (a route sheet, an
//   overlay's), as iOS's presented sheet covers it, and below the toasts (NNToastLayer's Z is above ELEVATION_DP, as
//   iOS's toast window is above the router's view where its prompt is); announced to TalkBack without moving its focus.
//   NNNavigator places it. Its × or a swipe dismisses it (`onDismiss`: not now). `busy` from the Update tap to the
//   switch: "Updating…", a spinner in the button.
// * NNUpdateRequired: the update sheet ("Update required", "Update to continue", the store's, "Connect to the internet").

package dev.nextnative.app

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView

/** Material 3's baseline roles in one appearance (the built-in update UIs' colours), `primary` the app's (NNAppAccent). */
private class NNUpdateColors(dark: Boolean, app: Int?) {
    val surface = if (dark) 0xFF2B2930.toInt() else 0xFFECE6F0.toInt() // surface container high
    val onSurface = if (dark) 0xFFE6E0E9.toInt() else 0xFF1D1B20.toInt()
    val variant = if (dark) 0xFFCAC4D0.toInt() else 0xFF49454F.toInt()
    val primary = NNAppAccent.pick(app, dark)
    val onPrimary = NNAppAccent.on(primary)
    val primaryText = dev.nextnative.style.NNThemeColor.accentText(app, dark) // (the accent as text: AA on `surface`)
    val error = if (dark) 0xFFF2B8B5.toInt() else 0xFFB3261E.toInt()

    companion object {
        fun isDark(c: Context) = (c.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        fun of(c: Context) = NNUpdateColors(isDark(c), NNAppAccent.app(c))
    }
}

/** The built-in update UIs' accent (button fill, icon tint), the twin of iOS's
 *  NNAppAccent: the app's own colour, its Web App Manifest's `theme_color` (the `nn_accent` colour resource,
 *  src/cli/splash.ts), per appearance as style/NNThemeColor.accent picks it; the button's text NNThemeColor.onAccent. */
object NNAppAccent {
    @Volatile private var read: Array<Int?>? = null // (read once: [the colour or null])

    fun app(c: Context): Int? = (read ?: arrayOf<Int?>(c.resources.getIdentifier("nn_accent", "color", c.packageName)
        .let { if (it != 0) c.getColor(it) else null }).also { read = it })[0]

    fun pick(app: Int?, dark: Boolean): Int = dev.nextnative.style.NNThemeColor.accent(app, dark)
    fun on(accent: Int): Int = dev.nextnative.style.NNThemeColor.onAccent(accent)
}

/** A filled primary button (`label`: the view that takes the tap, TalkBack's button) with a spinner over it while
 *  `busy` (the pill's and the sheet's). */
private class NNUpdateButton(context: Context, text: String, private val palette: NNUpdateColors, heightDp: Int, textSp: Float) : FrameLayout(context) {
    val label = TextView(context)
    private val spinner = ProgressBar(context)
    var busy = false
        set(value) {
            field = value
            label.setTextColor(if (value) palette.onPrimary and 0x00FFFFFF else palette.onPrimary) // (its size kept)
            label.isEnabled = !value
            spinner.visibility = if (value) VISIBLE else GONE
        }

    override fun setOnClickListener(l: OnClickListener?) = label.setOnClickListener(l)
    override fun setContentDescription(d: CharSequence?) { label.contentDescription = d }

    init {
        val dp = context.resources.displayMetrics.density
        label.minHeight = (heightDp * dp).toInt()
        label.isClickable = true
        label.isFocusable = true
        label.background = RippleDrawable(ColorStateList.valueOf((palette.onPrimary and 0x00FFFFFF) or 0x33000000),
            GradientDrawable().apply { cornerRadius = heightDp * dp; setColor(palette.primary) }, null)
        label.text = text
        label.setTextColor(palette.onPrimary)
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, textSp)
        label.typeface = Typeface.create(Typeface.DEFAULT, 500, false)
        label.gravity = Gravity.CENTER
        label.setPadding((20 * dp).toInt(), (6 * dp).toInt(), (20 * dp).toInt(), (6 * dp).toInt())
        addView(label, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        spinner.isIndeterminate = true
        spinner.indeterminateTintList = ColorStateList.valueOf(palette.onPrimary)
        spinner.visibility = GONE
        addView(spinner, LayoutParams((20 * dp).toInt(), (20 * dp).toInt(), Gravity.CENTER))
        nnButtonRole(label)
    }
}

class NNReloadPrompt(context: Context, onReload: () -> Unit, private val onDismiss: () -> Unit = {}) : LinearLayout(context) {
    companion object {
        /** Its Z among the activity container's views (below the toasts), and its shadow. */
        const val ELEVATION_DP = 6f
    }

    private val dp = context.resources.displayMetrics.density
    private val label: TextView
    private val button: NNUpdateButton
    private val close: TextView

    var busy = false
        set(value) {
            if (field == value) return
            field = value
            label.text = if (value) "Updating…" else "New version"
            button.busy = value
            close.visibility = if (value) INVISIBLE else VISIBLE
            if (value) announceForAccessibility("Loading the new version")
        }

    // a fling sideways or down dismisses it (the button and the × keep their taps)
    private val swipe = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onFling(e1: MotionEvent?, e2: MotionEvent, vx: Float, vy: Float): Boolean {
            if (busy || e1 == null) return false
            val dx = e2.rawX - e1.rawX
            val dy = e2.rawY - e1.rawY
            if (Math.abs(dx) < 40 * dp && dy < 24 * dp) return false
            val sideways = Math.abs(dx) >= dy
            animate().translationX(if (sideways) Math.signum(dx) * width else 0f).translationY(if (sideways) 0f else height + 40 * dp)
                .alpha(0f).setDuration(180).withEndAction { onDismiss() }.start()
            return true
        }
    })

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        swipe.onTouchEvent(ev)
        return super.dispatchTouchEvent(ev)
    }

    init {
        val c = NNUpdateColors.of(context)
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = GradientDrawable().apply { cornerRadius = 32 * dp; setColor(c.surface) }
        elevation = ELEVATION_DP * dp
        setPadding((8 * dp).toInt(), (6 * dp).toInt(), (2 * dp).toInt(), (6 * dp).toInt())
        minimumHeight = (56 * dp).toInt()
        isClickable = true // touches on the pill stay on it
        val icon = TextView(context).apply {
            text = "↓"
            setTextColor(c.onPrimary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(c.primary) }
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        addView(icon, LayoutParams((32 * dp).toInt(), (32 * dp).toInt()).apply { marginStart = (4 * dp).toInt() })
        label = TextView(context).apply {
            text = "New version"
            setTextColor(c.onSurface)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.create(Typeface.DEFAULT, 500, false)
            maxLines = 3
            contentDescription = "A new version is available"
        }
        addView(label, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = (12 * dp).toInt(); marginEnd = (12 * dp).toInt() })
        button = NNUpdateButton(context, "Update", c, 40, 14f).apply {
            contentDescription = "Update, opens this screen in the new version"
            setOnClickListener { onReload() }
        }
        addView(button, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        close = TextView(context).apply {
            text = "✕"
            setTextColor(c.variant)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            gravity = Gravity.CENTER
            isClickable = true
            isFocusable = true
            contentDescription = "Dismiss"
            background = RippleDrawable(ColorStateList.valueOf((c.onSurface and 0x00FFFFFF) or 0x1F000000), null,
                GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(0xFFFFFFFF.toInt()) })
            setOnClickListener { if (!busy) animate().alpha(0f).setDuration(150).withEndAction { onDismiss() }.start() }
            nnButtonRole(this)
        }
        addView(close, LayoutParams((48 * dp).toInt(), (48 * dp).toInt())) // Material's touch target (TalkBack's 48 dp)
        alpha = 0f
        translationY = 24 * dp
        animate().alpha(1f).translationY(0f).setDuration(250).start()
    }

    /** TalkBack hears it once it is on screen (its focus stays where it is). */
    fun announce() = announceForAccessibility("A new version is available")
}

/** The update sheet (contract §1.3.2; the twin of iOS's NNUpdateCard): a Material 3 card over the dimmed page with the
 *  app's icon, a title, one sentence and one filled primary button; `cover`: an opaque backdrop instead of the dim (a
 *  first launch: nothing of the embedded UI shows). In its own non-cancelable dialog window, so sheets, the page's own
 *  dialogs and Back stay under it. The keyboard goes, the field keeps its text: what the page holds is lost only when the
 *  user taps. `busy` from the tap to the switch: a spinner in the button (`busyOnTap`: set by the tap itself); busy
 *  ending with the card still up (the switch failed) shows `failureText` under the button, which tries again.
 *  `secondary`: a quiet second button (G1's "Not now") that dismisses the card, then runs its action. */
class NNUpdateRequired(
    activity: android.app.Activity,
    titleText: String = "Update required",
    bodyText: String = "Update now to keep using the app; unsaved changes on this screen will be lost.",
    buttonText: String = "Update",
    failureText: String = "The update did not finish. Check your connection and try again.",
    cover: Boolean = false,
    busyOnTap: Boolean = true,
    secondary: Pair<String, () -> Unit>? = null,
    onUpdate: () -> Unit,
) :
    android.app.Dialog(activity, if (NNUpdateColors.isDark(activity)) android.R.style.Theme_DeviceDefault_NoActionBar else android.R.style.Theme_DeviceDefault_Light_NoActionBar) {
    private val button: NNUpdateButton
    private val failure: TextView

    var busy = false
        set(value) {
            if (field == value) return
            field = value
            button.busy = value
            failure.visibility = if (value) View.GONE else View.VISIBLE
            if (!value) failure.announceForAccessibility(failure.text)
        }

    init {
        val c = context
        val dp = c.resources.displayMetrics.density
        val dark = NNUpdateColors.isDark(c)
        val k = NNUpdateColors.of(c)
        setCancelable(false)
        activity.currentFocus?.let { f ->
            (activity.getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).hideSoftInputFromWindow(f.windowToken, 0)
        }
        val card = LinearLayout(c).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            background = GradientDrawable().apply { cornerRadius = 28 * dp; setColor(k.surface) }
            elevation = 6 * dp
            setPadding((24 * dp).toInt(), (28 * dp).toInt(), (24 * dp).toInt(), ((if (secondary == null) 24 else 12) * dp).toInt())
        }
        val icon = ImageView(c).apply {
            setImageDrawable(try { activity.applicationInfo.loadIcon(activity.packageManager) } catch (e: Exception) { null })
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        val title = TextView(c).apply {
            text = titleText
            setTextColor(k.onSurface)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f) // headline small
            gravity = Gravity.CENTER
            isFocusable = true
            isAccessibilityHeading = true
        }
        val body = TextView(c).apply {
            text = bodyText
            setTextColor(k.variant)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f) // body medium
            setLineSpacing(0f, 1.2f)
            gravity = Gravity.CENTER
        }
        button = NNUpdateButton(c, buttonText, k, 48, 15f).apply {
            setOnClickListener { if (busyOnTap) this@NNUpdateRequired.busy = true; onUpdate() }
        }
        failure = TextView(c).apply {
            text = failureText
            setTextColor(k.error)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        val wrap = LinearLayout.LayoutParams.WRAP_CONTENT
        val match = LinearLayout.LayoutParams.MATCH_PARENT
        card.addView(icon, LinearLayout.LayoutParams((64 * dp).toInt(), (64 * dp).toInt()))
        card.addView(title, LinearLayout.LayoutParams(match, wrap).apply { topMargin = (16 * dp).toInt() })
        card.addView(body, LinearLayout.LayoutParams(match, wrap).apply { topMargin = (8 * dp).toInt() })
        card.addView(button, LinearLayout.LayoutParams(match, wrap).apply { topMargin = (24 * dp).toInt() })
        card.addView(failure, LinearLayout.LayoutParams(match, wrap).apply { topMargin = (8 * dp).toInt() })
        if (secondary != null) {
            card.addView(TextView(c).apply {
                text = secondary.first
                setTextColor(k.primaryText)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                typeface = Typeface.create(Typeface.DEFAULT, 500, false)
                gravity = Gravity.CENTER
                minHeight = (48 * dp).toInt()
                isClickable = true
                isFocusable = true
                background = RippleDrawable(ColorStateList.valueOf((k.primary and 0x00FFFFFF) or 0x1F000000), null,
                    GradientDrawable().apply { cornerRadius = 24 * dp; setColor(0xFFFFFFFF.toInt()) })
                setOnClickListener { dismiss(); secondary.second() }
                nnButtonRole(this)
            }, LinearLayout.LayoutParams(match, wrap).apply { topMargin = (4 * dp).toInt() })
        }
        val root = FrameLayout(c).apply { setPadding((24 * dp).toInt(), (24 * dp).toInt(), (24 * dp).toInt(), (24 * dp).toInt()) }
        val width = minOf((360 * dp).toInt(), c.resources.displayMetrics.widthPixels - (48 * dp).toInt())
        root.addView(card, FrameLayout.LayoutParams(width, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        val scroll = android.widget.ScrollView(c).apply { isFillViewport = true; addView(root) } // (a large font scale)
        setContentView(scroll)
        window?.setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
        val backdrop = if (cover) (if (dark) 0xFF141218.toInt() else 0xFFFEF7FF.toInt()) else 0x66000000
        window?.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(backdrop))
        window?.setWindowAnimations(android.R.style.Animation_Dialog)
        setOnShowListener { title.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED); title.announceForAccessibility(titleText) }
    }
}

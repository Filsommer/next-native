// The dialog of `<input type=color>` (main thread): Chrome for Android's own (components/browser_ui/color: "Select
// color"), rebuilt from framework views as measured on the emulator:
//   * Suggestions: the `<datalist>`'s colors when the input has a `list`, else Chrome's eight (red, cyan, blue, green,
//     magenta, yellow, black, white), up to four a row in equal columns, each a white 46 dp square in a 2 px #747775
//     frame with the color inset, named for TalkBack ("Red"; a datalist option: its label, else its value);
//   * Custom: Hue, Saturation and Value bars (gradients in the same frame) under a SeekBar each with a blue pentagon
//     thumb; they start at 0 as Chrome's do (moving only the hue gives black), and each move sets the chosen color;
//   * the Custom / Suggestions switch, "Chosen color" with its swatch (the input's value at first), Cancel and Set.
// A tap on a swatch only chooses it; Set posts the chosen color to nn-core (NNControl.colorPicked: input and change
// when it differs, as Blink's ColorInputType::DidChooseColor); Cancel, Back or a tap outside post nothing.

package dev.nextnative.forms

import android.app.AlertDialog
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.render.NNControlView

object NNColorPicker {
    /** Chrome's default suggestions and their names (ColorPickerDialog's DEFAULT_COLORS). */
    private val DEFAULTS = listOf(Color.RED to "Red", Color.CYAN to "Cyan", Color.BLUE to "Blue", Color.GREEN to "Green",
        Color.MAGENTA to "Magenta", Color.YELLOW to "Yellow", Color.BLACK to "Black", Color.WHITE to "White")
    private const val FRAME = 0xFF747775.toInt()

    fun show(s: NNControlSpec) {
        val host = NNNavigator.activity ?: return
        // the system's dialog theme (Material You on Android 12+, as Chrome's dialog), dark with the system's night mode
        val night = (host.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        val theme = if (night) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert
        val activity = android.view.ContextThemeWrapper(host, theme)
        val (textColor, accent) = activity.obtainStyledAttributes(intArrayOf(android.R.attr.textColorPrimary, android.R.attr.colorAccent))
            .let { a -> (a.getColor(0, Color.BLACK) to a.getColor(1, 0xFF4C5E8B.toInt())).also { a.recycle() } }
        val c = s.control
        val d = activity.resources.displayMetrics.density
        fun dp(v: Float) = Math.round(v * d)
        var chosen = NNControlView.colorOf(s.value)

        // the chosen color's swatch (and the frames of every swatch): white in a 2 px frame, the color inset 6 dp
        fun swatch(color: Int): Pair<FrameLayout, View> {
            val frame = FrameLayout(activity)
            frame.background = GradientDrawable().apply { setColor(Color.WHITE); setStroke(maxOf(1, Math.round(d * 0.65f)), FRAME); cornerRadius = 1.5f * d }
            val inner = View(activity).apply { setBackgroundColor(color) }
            frame.addView(inner, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT).apply { setMargins(dp(6f), dp(6f), dp(6f), dp(6f)) })
            return frame to inner
        }
        val (chosenFrame, chosenView) = swatch(chosen)
        val chosenRow = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        chosenRow.addView(TextView(activity).apply { text = "Chosen color"; setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 16f); setTextColor(textColor) },
            LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginEnd = dp(8f) })
        chosenRow.addView(chosenFrame, LinearLayout.LayoutParams(dp(46f), dp(46f)).apply { marginEnd = dp(12f) })
        fun choose(color: Int) {
            chosen = color
            chosenView.setBackgroundColor(color)
            chosenRow.contentDescription = "Chosen color" + hex(color).uppercase()
        }
        choose(chosen)

        // suggestions: the datalist's colors, else Chrome's eight; four a row at most, equal columns
        val list = s.datalist?.let { l -> (0 until l.size / 2).map { i -> NNControlView.colorOf(l[2 * i]) to l[2 * i + 1].ifEmpty { l[2 * i] } } } // #rrggbb only (NNControl.datalist)
        val colors = if (list.isNullOrEmpty()) DEFAULTS else list
        val perRow = minOf(4, colors.size)
        val grid = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        for (row in colors.chunked(perRow)) {
            val line = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
            for ((color, name) in row) {
                val cell = FrameLayout(activity)
                val (frame, _) = swatch(color)
                frame.contentDescription = name
                frame.isClickable = true
                frame.setOnClickListener { choose(color) }
                cell.addView(frame, FrameLayout.LayoutParams(dp(46f), dp(46f), Gravity.CENTER))
                line.addView(cell, LinearLayout.LayoutParams(0, dp(46f), 1f))
            }
            repeat(perRow - row.size) { line.addView(View(activity), LinearLayout.LayoutParams(0, dp(46f), 1f)) }
            grid.addView(line, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(8f) })
        }

        // custom: hue, saturation, value from 0 (Chrome's ColorPickerAdvanced starts there whatever the value)
        val hsv = floatArrayOf(0f, 0f, 0f)
        val custom = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        val gradients = ArrayList<GradientDrawable>()
        fun refresh() {
            gradients[1].colors = intArrayOf(Color.HSVToColor(floatArrayOf(hsv[0], 0f, 1f)), Color.HSVToColor(floatArrayOf(hsv[0], 1f, 1f)))
            gradients[2].colors = intArrayOf(Color.HSVToColor(floatArrayOf(hsv[0], hsv[1], 0f)), Color.HSVToColor(floatArrayOf(hsv[0], hsv[1], 1f)))
        }
        for ((i, label) in listOf("Hue", "Saturation", "Value").withIndex()) {
            val gauge = FrameLayout(activity)
            gauge.addView(TextView(activity).apply { text = label; setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 18f); setTextColor(textColor) },
                FrameLayout.LayoutParams(MATCH_PARENT, dp(24f)).apply { marginStart = dp(14f); marginEnd = dp(14f) })
            val g = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                if (i == 0) IntArray(7) { Color.HSVToColor(floatArrayOf(it * 60f % 360f, 1f, 1f)) }.also { it[6] = Color.RED } else intArrayOf(Color.WHITE, Color.WHITE))
            gradients.add(g)
            val border = FrameLayout(activity).apply { background = GradientDrawable().apply { setColor(Color.WHITE); setStroke(maxOf(1, Math.round(d * 0.65f)), FRAME); cornerRadius = 1.5f * d } }
            border.addView(View(activity).apply { background = g }, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT).apply { setMargins(dp(1f), dp(1f), dp(1f), dp(1f)) })
            gauge.addView(border, FrameLayout.LayoutParams(MATCH_PARENT, dp(48f)).apply { topMargin = dp(27f); marginStart = dp(14f); marginEnd = dp(14f) })
            val bar = SeekBar(activity)
            bar.max = if (i == 0) 360 else 100
            bar.progressDrawable = GradientDrawable().apply { setColor(Color.TRANSPARENT) }
            bar.thumb = Pentagon(dp(24f), dp(33f))
            bar.splitTrack = false
            bar.setPadding(dp(14f), 0, dp(14f), 0)
            bar.contentDescription = label
            bar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(b: SeekBar, p: Int, fromUser: Boolean) {
                    hsv[i] = if (i == 0) p.toFloat() else p / 100f
                    refresh()
                    choose(Color.HSVToColor(hsv))
                }
                override fun onStartTrackingTouch(b: SeekBar) {}
                override fun onStopTrackingTouch(b: SeekBar) {}
            })
            gauge.addView(bar, FrameLayout.LayoutParams(MATCH_PARENT, dp(38f)).apply { topMargin = dp(58f) }) // the thumb 33 dp under the gradient top, as Chrome
            custom.addView(gauge, LinearLayout.LayoutParams(MATCH_PARENT, dp(96f)))
        }
        refresh()

        // the footer: Custom / Suggestions on the start side, the chosen color on the end side
        val switcher = Button(activity, null, android.R.attr.borderlessButtonStyle).apply { text = "Custom"; isAllCaps = false; setTextColor(accent) }
        switcher.setOnClickListener {
            val toCustom = custom.visibility != View.VISIBLE
            custom.visibility = if (toCustom) View.VISIBLE else View.GONE
            grid.visibility = if (toCustom) View.GONE else View.VISIBLE
            switcher.text = if (toCustom) "Suggestions" else "Custom"
        }
        val footer = FrameLayout(activity)
        footer.addView(switcher, FrameLayout.LayoutParams(WRAP_CONTENT, dp(46f), Gravity.START or Gravity.CENTER_VERTICAL))
        footer.addView(chosenRow, FrameLayout.LayoutParams(WRAP_CONTENT, dp(46f), Gravity.END or Gravity.CENTER_VERTICAL))

        val content = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(23f), dp(10f), dp(23f), dp(10f)) }
        content.addView(grid, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        content.addView(custom, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        content.addView(footer, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(2f) })
        val scroll = ScrollView(activity).apply { addView(content) }

        val dialog = AlertDialog.Builder(host, theme)
            .setTitle("Select color")
            .setView(scroll)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Set") { _, _ -> val v = hex(chosen); NNCore.post { c.colorPicked(v) } }
            .create()
        if (!NNControlView.showPickerDialog(dialog)) return
        // Chrome's dialog frame (measured): the screen less 10 dp a side (at most 560 dp), 24 dp corners, a 32 % scrim and,
        // light, its #faf8fe surface (the system dialog's background is inset and narrower); dark keeps the theme's surface
        dialog.window?.let { w ->
            val surface = if (night) activity.obtainStyledAttributes(intArrayOf(android.R.attr.colorBackground)).let { a -> a.getColor(0, 0xFF2B2930.toInt()).also { a.recycle() } }
                else 0xFFFAF8FE.toInt()
            w.setBackgroundDrawable(GradientDrawable().apply { setColor(surface); cornerRadius = 24f * d })
            w.setDimAmount(0.32f)
            w.setLayout(minOf(host.resources.displayMetrics.widthPixels - dp(20f), dp(560f)), android.view.WindowManager.LayoutParams.WRAP_CONTENT)
        }
    }

    private fun hex(c: Int) = String.format(java.util.Locale.ROOT, "#%02x%02x%02x", Color.red(c), Color.green(c), Color.blue(c))

    /** Chrome's slider handle: a blue pentagon pointing up (a lighter roof over the body). */
    private class Pentagon(private val w: Int, private val h: Int) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val path = Path()
        override fun getIntrinsicWidth() = w
        override fun getIntrinsicHeight() = h
        override fun draw(canvas: Canvas) {
            val b = bounds
            val roof = b.top + b.height() * 0.32f
            path.reset(); path.moveTo(b.exactCenterX(), b.top.toFloat()); path.lineTo(b.right.toFloat(), roof); path.lineTo(b.left.toFloat(), roof); path.close()
            paint.color = 0xFF43BAE4.toInt(); canvas.drawPath(path, paint)
            paint.color = 0xFF1D92D0.toInt(); canvas.drawRect(b.left.toFloat(), roof, b.right.toFloat(), b.bottom.toFloat(), paint)
        }
        override fun setAlpha(alpha: Int) { paint.alpha = alpha }
        override fun setColorFilter(cf: ColorFilter?) { paint.colorFilter = cf }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }
}

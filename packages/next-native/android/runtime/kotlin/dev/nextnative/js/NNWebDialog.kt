// alert() / confirm() / prompt() (src/runtime/web/window.js → __nnWeb.dialog), the twin of
// ios/Runtime/JS/Web/iOS/NNWebDialog.swift: a framework AlertDialog laid out as Chrome on Android's (the message;
// confirm and prompt add Cancel and OK, alert has OK; prompt has a single-line field holding the default value; back
// cancels, a tap outside does nothing), without Chrome's "<host> says" title (an app has no origin to name; iOS shows
// none either). Browsers block the page's JavaScript until the dialog is answered and return the answer synchronously.
//
// JS runs on nn-core (app/NNCore), not on main, so nn-core simply waits for the answer while main shows the dialog. This
// is Chrome's own model: its renderer's main thread (JS, DOM, style, layout) waits on a sync IPC while the browser
// process shows the dialog, and nn-core is that thread here (it owns JS, the native DOM, the cascade and layout):
//   * main keeps running: the dialog animates and takes input, mounted views scroll and draw;
//   * everything else for nn-core (timers, fetch callbacks, events, island mounts, Fast Refresh patches, layout passes)
//     queues on its Looper and runs in order after the JS that called the dialog returned (microtasks first), as the
//     browser runs the tasks it held. No gate as on iOS (NNJSModalGate), where JS shares main with UIKit and has to
//     spin a nested run loop; Android has no public nested Looper either.
// Main never waits for nn-core (it posts to it), so the wait cannot deadlock; the launch's bounded waits
// (NNLaunch.awaitScreen, NNScreen.awaitFirst) only delay the dialog by their timeout. Without an activity the dialog is
// answered as dismissed at once (alert undefined, confirm false, prompt null), as browsers answer a dialog they do not
// show; if the activity goes away while one is open, it is answered as dismissed too.
// `buttons` (next-native/alert, modules/alert): a titled alert with the app's buttons, React Native's Alert.alert: the
// message is JSON {title, message, buttons: [{label, style: default | cancel | destructive}]} (none: one "OK"), the
// answer the pressed button's index ("0", "1"…) or null when it closed without one. Buttons sit as React Native places
// them (one: positive; two: negative, positive; three: neutral, negative, positive; a cancel-style one takes the
// negative slot), more than three stack in the dialog's content; destructive ones in the error colour; back answers
// the cancel button (none: back does nothing, as iOS has no way out but a button).
// The open dialog is visible to agent automation (`current`, `answer`, `onOpen`: automation/NNAutomation), to the OTA
// switch's safe point (`isOpen`: something is presented) and to the test hooks (testing/NNTestScript).

package dev.nextnative.js

import android.app.Activity
import android.app.AlertDialog
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.Log
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import java.util.concurrent.ArrayBlockingQueue

object NNWebDialog {
    class Info(@JvmField val kind: String, @JvmField val message: String, @JvmField val defaultValue: String,
               @JvmField val title: String = "", @JvmField val buttons: List<Pair<String, String>> = emptyList()) {
        val json: Map<String, Any?> get() = mapOf("kind" to kind, "message" to message, "defaultValue" to defaultValue) +
            (if (kind == "buttons") mapOf("title" to title, "buttons" to buttons.map { mapOf("label" to it.first, "style" to it.second) }) else emptyMap())

        /** The answer to `buttons` without a tap: the index in `text` if it names one, else accept → the last button
         *  that is not cancel (cancel when it is the only one), dismiss → the cancel button (null without one). */
        fun choice(accept: Boolean, text: String?): String? {
            text?.toIntOrNull()?.let { if (it in buttons.indices) return "$it" }
            val cancel = buttons.indexOfFirst { it.second == "cancel" }.takeIf { it >= 0 }
            if (!accept) return cancel?.toString()
            return (buttons.indexOfLast { it.second != "cancel" }.takeIf { it >= 0 } ?: cancel)?.toString()
        }

        companion object {
            fun parse(kind: String, message: String, defaultValue: String, ok: () -> String): Info {
                if (kind != "buttons") return Info(kind, message, defaultValue)
                val spec = try { org.json.JSONObject(message) } catch (e: org.json.JSONException) { org.json.JSONObject() }
                val list = spec.optJSONArray("buttons")
                val buttons = (0 until (list?.length() ?: 0)).map { i ->
                    val b = list!!.optJSONObject(i) ?: org.json.JSONObject()
                    b.optString("label") to b.optString("style", "default")
                }.ifEmpty { listOf(ok() to "default") }
                return Info(kind, spec.optString("message"), "", spec.optString("title"), buttons)
            }
        }
    }

    private val main = Handler(Looper.getMainLooper())

    /** The dialog JS waits for (set from the call until the answer; nn-core is parked meanwhile). */
    @Volatile var current: Info? = null
        private set
    /** Dialogs that blocked so far (automation tells "the next one opened" from "the same one"). */
    @Volatile var opened = 0
        private set
    val isOpen: Boolean get() = current != null

    /** Called on main once a dialog is on screen (automation answers a pending request with it). */
    val onOpen = java.util.concurrent.CopyOnWriteArrayList<(Info) -> Unit>()

    /** Main: the dialog on screen and how to answer it. */
    private var dialog: AlertDialog? = null
    private var finish: ((Boolean, String?) -> Unit)? = null

    /** The answer as `__nnWeb.dialog` returns it: confirm → Boolean, prompt → String or null, alert → null. */
    fun call(kind: String, message: String, defaultValue: String): Any? {
        val answer = run(kind, message, defaultValue)
        return when (kind) {
            "confirm" -> answer != null
            "prompt", "buttons" -> answer
            else -> null
        }
    }

    /** nn-core: shows the dialog and waits for it. The text (prompt), "" (OK on alert/confirm) or null (dismissed). */
    fun run(kind: String, message: String, defaultValue: String): String? {
        val info = Info.parse(kind, message, defaultValue) {
            dev.nextnative.app.NNNavigator.activity?.getString(android.R.string.ok) ?: "OK"
        }
        val answer = ArrayBlockingQueue<Array<String?>>(1)
        current = info
        opened++
        main.post {
            val activity = dev.nextnative.app.NNNavigator.activity
            if (activity == null || activity.isFinishing || activity.isDestroyed) {
                Log.w("next-native", "$kind() was called with no activity on screen: answered as dismissed")
                answer.put(arrayOf(null))
                return@post
            }
            show(activity, info) { value -> answer.put(arrayOf(value)) }
        }
        val value = try { answer.take()[0] } finally { current = null }
        return value
    }

    /** Answers the open dialog: `accept` is OK (prompt: `text`, else the field's), false is Cancel. Main. False when
     *  none is open. */
    fun answer(accept: Boolean, text: String? = null): Boolean {
        val f = finish ?: return false
        f(accept, text)
        return true
    }

    /** The activity is going away: an open dialog is answered as dismissed (main). */
    fun activityDestroyed(activity: Activity) {
        if (dialog?.context?.let { unwrap(it) } === activity) answer(false)
    }

    private fun unwrap(c: android.content.Context): android.content.Context? {
        var x: android.content.Context? = c
        while (x is android.content.ContextWrapper && x !is Activity) x = x.baseContext
        return x
    }

    private fun show(activity: Activity, info: Info, done: (String?) -> Unit) {
        val density = activity.resources.displayMetrics.density
        var field: EditText? = null
        // the system's own dialog look (DeviceDefault: Material 3's rounded card and title-case buttons on current
        // Android, what Chrome's dialogs look like), light or dark with the system's night mode, as Chrome follows it
        val night = (activity.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        val theme = if (night) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert
        val builder = AlertDialog.Builder(activity, theme)
        if (info.kind != "buttons" || info.message.isNotEmpty()) builder.setMessage(info.message)
        if (info.title.isNotEmpty()) builder.setTitle(info.title)
        val stacked = info.kind == "buttons" && info.buttons.size > 3
        val stack = if (stacked) android.widget.LinearLayout(builder.context).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setPadding((12 * density).toInt(), (8 * density).toInt(), (12 * density).toInt(), (8 * density).toInt())
            builder.setView(this)
        } else null
        if (info.kind == "prompt") {
            val edit = EditText(builder.context).apply {
                setText(info.defaultValue)
                setSingleLine(true)
                inputType = InputType.TYPE_CLASS_TEXT
                imeOptions = EditorInfo.IME_ACTION_DONE
                setSelection(text.length)
            }
            field = edit
            // the dialog's content inset (Material: 24 dp), as Chrome's field lines up with its message
            builder.setView(FrameLayout(builder.context).apply {
                setPadding((20 * density).toInt(), (8 * density).toInt(), (20 * density).toInt(), 0)
                addView(edit)
            })
        }
        var answered = false
        val d = builder.create()
        val end = { accept: Boolean, text: String? ->
            if (!answered) {
                answered = true
                if (text != null) field?.setText(text)
                val value = if (info.kind == "buttons") info.choice(accept, text)
                    else if (!accept) null else if (info.kind == "prompt") field?.text?.toString() ?: "" else ""
                finish = null
                dialog = null
                if (d.isShowing) try { d.dismiss() } catch (e: IllegalArgumentException) {} // the window already went
                done(value)
            }
        }
        val error = if (night) 0xFFF2B8B5.toInt() else 0xFFB3261E.toInt() // Material 3's error colour
        val slots = mutableMapOf<Int, Int>() // dialog button → index (destructive ones recoloured once shown)
        if (info.kind == "buttons") {
            val cancel = info.buttons.indexOfFirst { it.second == "cancel" }
            if (stack != null) info.buttons.forEachIndexed { i, b ->
                stack.addView(android.widget.Button(builder.context, null, android.R.attr.borderlessButtonStyle).apply {
                    text = b.first
                    gravity = android.view.Gravity.END or android.view.Gravity.CENTER_VERTICAL
                    if (b.second == "destructive") setTextColor(error)
                    setOnClickListener { end(true, "$i") }
                })
            } else {
                val order = listOf(listOf(AlertDialog.BUTTON_POSITIVE), listOf(AlertDialog.BUTTON_NEGATIVE, AlertDialog.BUTTON_POSITIVE),
                    listOf(AlertDialog.BUTTON_NEUTRAL, AlertDialog.BUTTON_NEGATIVE, AlertDialog.BUTTON_POSITIVE))[info.buttons.size - 1]
                val free = if (cancel >= 0 && info.buttons.size > 1) order - AlertDialog.BUTTON_NEGATIVE else order
                var next = 0
                info.buttons.forEachIndexed { i, b ->
                    val which = if (i == cancel && info.buttons.size > 1) AlertDialog.BUTTON_NEGATIVE else free[next++]
                    slots[which] = i
                    d.setButton(which, b.first) { _, _ -> end(true, "$i") }
                }
            }
            d.setCancelable(cancel >= 0) // back: the cancel button; without one, as iOS, only a button closes it
        } else {
            val ok = activity.getString(android.R.string.ok)
            d.setButton(AlertDialog.BUTTON_POSITIVE, ok) { _, _ -> end(true, null) }
            if (info.kind != "alert") d.setButton(AlertDialog.BUTTON_NEGATIVE, activity.getString(android.R.string.cancel)) { _, _ -> end(false, null) }
            d.setCancelable(true) // back: Cancel (alert: closes it), as Chrome
        }
        d.setCanceledOnTouchOutside(false) // a tap outside does nothing, as Chrome
        d.setOnCancelListener { end(false, null) }
        d.setOnDismissListener { end(false, null) } // dismissed by anything else: as Cancel
        field?.setOnEditorActionListener { _, action, _ -> if (action == EditorInfo.IME_ACTION_DONE) { end(true, null); true } else false }
        dialog = d
        finish = end
        d.show()
        for ((which, i) in slots) if (info.buttons[i].second == "destructive") d.getButton(which)?.setTextColor(error)
        for (l in onOpen) l(info)
    }
}

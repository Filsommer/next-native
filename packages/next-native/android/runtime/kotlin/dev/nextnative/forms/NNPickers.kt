// The platform pickers of date, time and file inputs (main thread), the twins of NNDatePickerController
// (ios/Runtime/Forms/NNDateControl.swift) and NNFileControl.swift's pickers, as Chrome on Android opens them:
//   * date, month, week: android.app.DatePickerDialog (min/max bound it; a week is the ISO week of the chosen day);
//     time: TimePickerDialog (the device's 12/24-hour setting); datetime-local: the date, then the time. Set commits,
//     Clear empties, Cancel leaves the value. The choice is posted to nn-core (NNControl.picked: step, input, change).
//   * file: the camera (MediaStore.ACTION_IMAGE_CAPTURE into our NNFileProvider) for `capture` on a device with one,
//     else ACTION_GET_CONTENT (`accept` as MIME types; `multiple`: EXTRA_ALLOW_MULTIPLE), through the Activity's
//     onActivityResult (app/NNActivityResults). The documents are copied into cache/nn-files/<uuid>/ on a worker
//     (removed when replaced, with the control, and at the first pick of a process), then NNControl.filesPicked.

package dev.nextnative.forms

import android.app.Activity
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.ClipData
import android.content.DialogInterface
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import dev.nextnative.app.NNActivityResults
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.render.NNControlView
import dev.nextnative.runtime.NNFileProvider
import java.io.File
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.temporal.IsoFields
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

object NNPickers {
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-files").apply { isDaemon = true } }
    private var purged = false

    // MARK: date and time

    fun showDate(s: NNControlSpec) {
        val activity = NNNavigator.activity ?: return
        val k = NNDateValue.Kind.of(s.dateType ?: return) ?: return
        val c = s.control
        val current = s.dateValue?.takeIf { it.isNotEmpty() }
        if (s.platformLook && s.pickerStyle == "wheels" && (k == NNDateValue.Kind.DATE || k == NNDateValue.Kind.TIME || k == NNDateValue.Kind.DATETIME_LOCAL))
            return if (k == NNDateValue.Kind.TIME) showTimeWheels(activity, s, null) else showDateWheels(activity, s, k, current)
        if (k == NNDateValue.Kind.TIME) return showTime(activity, s, null)
        // the day the dialog starts on: the value's (a week's Monday, a month's first), else today inside min/max
        val day = current?.let { NNDateValue.number(k, it) }?.let { dayOf(k, it) } ?: clamp(LocalDate.now(), s, k)
        val dialog = DatePickerDialog(activity, null, day.year, day.monthValue - 1, day.dayOfMonth)
        bound(s.min, k)?.let { dialog.datePicker.minDate = localMs(it) }
        bound(s.max, k)?.let { dialog.datePicker.maxDate = localMs(it) }
        dialog.setButton(DialogInterface.BUTTON_POSITIVE, activity.getString(android.R.string.ok)) { _, _ ->
            val p = dialog.datePicker
            val d = LocalDate.of(p.year, p.month + 1, p.dayOfMonth)
            val v = when (k) {
                NNDateValue.Kind.MONTH -> String.format(Locale.ROOT, "%04d-%02d", d.year, d.monthValue)
                NNDateValue.Kind.WEEK -> String.format(Locale.ROOT, "%04d-W%02d", d.get(IsoFields.WEEK_BASED_YEAR), d.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR))
                else -> d.toString()
            }
            if (k == NNDateValue.Kind.DATETIME_LOCAL) showTime(activity, s, v, dialog) else NNCore.post { c.picked(v) }
        }
        dialog.setButton(DialogInterface.BUTTON_NEUTRAL, "Clear") { _, _ -> NNCore.post { c.picked("") } }
        NNControlView.showPickerDialog(dialog)
    }

    /** The time dialog; for datetime-local `date` is the day just chosen. */
    private fun showTime(activity: Activity, s: NNControlSpec, date: String?, calendar: DialogInterface? = null) {
        val c = s.control
        val current = s.dateValue?.takeIf { it.isNotEmpty() }?.substringAfter('T')
        val now = java.time.LocalTime.now()
        val h = current?.take(2)?.toIntOrNull() ?: now.hour
        val m = current?.substring(3, 5)?.toIntOrNull() ?: now.minute
        val dialog = TimePickerDialog(activity, { _, hour, minute ->
            val t = String.format(Locale.ROOT, "%02d:%02d", hour, minute)
            NNCore.post { c.picked(if (date != null) "${date}T$t" else t) }
        }, h, m, android.text.format.DateFormat.is24HourFormat(activity))
        dialog.setButton(DialogInterface.BUTTON_NEUTRAL, "Clear") { _, _ -> NNCore.post { c.picked("") } }
        NNControlView.showPickerDialog(dialog, replacing = calendar)
    }

    /** `--native-look: platform` + `--native-picker-style: wheels`: the spinner DatePicker / TimePicker (their default
     *  mode with no style: the framework's spinners) in a dialog. */
    private fun showDateWheels(activity: Activity, s: NNControlSpec, k: NNDateValue.Kind, current: String?) {
        val c = s.control
        val day = current?.let { NNDateValue.number(k, it) }?.let { dayOf(k, it) } ?: clamp(LocalDate.now(), s, k)
        val picker = android.widget.DatePicker(activity, null, 0, 0)
        picker.calendarViewShown = false
        picker.spinnersShown = true
        bound(s.min, k)?.let { picker.minDate = localMs(it) }
        bound(s.max, k)?.let { picker.maxDate = localMs(it) }
        picker.updateDate(day.year, day.monthValue - 1, day.dayOfMonth)
        val dialog = android.app.AlertDialog.Builder(activity)
            .setView(picker)
            .setPositiveButton(android.R.string.ok) { calendar, _ ->
                val v = LocalDate.of(picker.year, picker.month + 1, picker.dayOfMonth).toString()
                if (k == NNDateValue.Kind.DATETIME_LOCAL) showTimeWheels(activity, s, v, calendar) else NNCore.post { c.picked(v) }
            }
            .setNeutralButton("Clear") { _, _ -> NNCore.post { c.picked("") } }
            .create()
        NNControlView.showPickerDialog(dialog)
    }

    private fun showTimeWheels(activity: Activity, s: NNControlSpec, date: String?, calendar: DialogInterface? = null) {
        val c = s.control
        val current = s.dateValue?.takeIf { it.isNotEmpty() }?.substringAfter('T')
        val now = java.time.LocalTime.now()
        val picker = android.widget.TimePicker(activity, null, 0, 0)
        picker.setIs24HourView(android.text.format.DateFormat.is24HourFormat(activity))
        picker.hour = current?.take(2)?.toIntOrNull() ?: now.hour
        picker.minute = current?.substring(3, 5)?.toIntOrNull() ?: now.minute
        val dialog = android.app.AlertDialog.Builder(activity)
            .setView(picker)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                val t = String.format(Locale.ROOT, "%02d:%02d", picker.hour, picker.minute)
                NNCore.post { c.picked(if (date != null) "${date}T$t" else t) }
            }
            .setNeutralButton("Clear") { _, _ -> NNCore.post { c.picked("") } }
            .create()
        NNControlView.showPickerDialog(dialog, replacing = calendar)
    }

    private fun dayOf(k: NNDateValue.Kind, n: Double): LocalDate =
        if (k == NNDateValue.Kind.MONTH) LocalDate.of(1970 + Math.floorDiv(n.toInt(), 12), Math.floorMod(n.toInt(), 12) + 1, 1)
        else LocalDate.ofEpochDay(Math.floorDiv(n.toLong(), 86_400_000L))

    private fun bound(v: String?, k: NNDateValue.Kind): LocalDate? = v?.let { NNDateValue.number(k, it) }?.let { dayOf(k, it) }

    private fun clamp(d: LocalDate, s: NNControlSpec, k: NNDateValue.Kind): LocalDate {
        bound(s.min, k)?.let { if (d < it) return it }
        bound(s.max, k)?.let { if (d > it) return it }
        return d
    }

    /** DatePicker's bounds are instants in the device's zone: that day's local midnight. */
    private fun localMs(d: LocalDate): Long = d.atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()

    // MARK: files

    fun showFiles(s: NNControlSpec) {
        val c = s.control
        val activity = NNNavigator.activity ?: return NNCore.post { c.pickFailed() }
        val accept = (s.accept ?: "").split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        val camera = s.capture && activity.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
        if (camera) {
            val raw = File(NNFileProvider.directory(activity, "camera"), "capture-${UUID.randomUUID()}.jpg")
            raw.createNewFile()
            val uri = NNFileProvider.uriFor(activity, "camera", raw.name)
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                clipData = ClipData.newRawUri("", uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val started = NNActivityResults.start(intent) { code, _ ->
                if (code == Activity.RESULT_OK && raw.length() > 0) copy(c, listOf(Uri.fromFile(raw) to "image.jpg")) { raw.delete() }
                else { raw.delete(); NNCore.post { c.pickCancelled() } }
            }
            if (started) return
            raw.delete()
        }
        // MIME types from `accept`: wildcards and types as they are, `.ext` through the extension map
        val types = accept.mapNotNull { if (it.startsWith(".")) MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1)) else it }.distinct()
        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = types.singleOrNull() ?: "*/*"
            if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            if (s.multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }
        val started = NNActivityResults.start(intent) { code, data ->
            val uris = ArrayList<Uri>()
            val clip = data?.clipData
            if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add) else data?.data?.let(uris::add)
            uris.retainAll { NNFileProvider.foreignDocument(activity, it) } // (any app answers: never a file: or our own provider's URI)
            if (code != Activity.RESULT_OK || uris.isEmpty()) NNCore.post { c.pickCancelled() }
            else copy(c, uris.map { it to null }) {}
        }
        if (!started) NNCore.post { c.pickFailed() }
    }

    /** Copies the picked documents into a fresh cache/nn-files/<uuid>/ on the worker, then hands them to nn-core. */
    private fun copy(c: NNControl, sources: List<Pair<Uri, String?>>, cleanup: () -> Unit) {
        val ctx = NNNavigator.activity?.applicationContext ?: return NNCore.post { c.pickCancelled() }
        io.execute {
            val root = File(ctx.cacheDir, "nn-files")
            if (!purged) { purged = true; root.deleteRecursively() } // what earlier processes left
            val dir = File(root, UUID.randomUUID().toString()).apply { mkdirs() }
            val picked = ArrayList<NNPickedFile>()
            for ((i, src) in sources.withIndex()) {
                val (uri, fallback) = src
                try {
                    var name = fallback
                    var modified = 0L
                    if (uri.scheme == "content") ctx.contentResolver.query(uri, null, null, null, null)?.use { cur ->
                        if (cur.moveToFirst()) {
                            cur.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = name ?: cur.getString(it) }
                            cur.getColumnIndex("last_modified").takeIf { it >= 0 }?.let { modified = cur.getLong(it) }
                        }
                    }
                    val fileName = dev.nextnative.model.NNOrigin.pickedFileName(name ?: uri.lastPathSegment)
                    val dest = File(File(dir, "$i").apply { mkdirs() }, fileName)
                    (ctx.contentResolver.openInputStream(uri) ?: continue).use { input -> dest.outputStream().use { input.copyTo(it) } }
                    val type = (if (uri.scheme == "content") ctx.contentResolver.getType(uri) else null)
                        ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(dest.extension.lowercase()) ?: ""
                    picked.add(NNPickedFile(dest.absolutePath, fileName, type, dest.length(), (if (modified > 0) modified else System.currentTimeMillis()).toDouble()))
                } catch (e: Exception) {
                    android.util.Log.w("next-native", "file input: cannot read $uri: $e")
                }
            }
            cleanup()
            NNCore.post { c.filesPicked(picked, dir) }
        }
    }

    /** Automation (debug builds): files on the device picked as a picker would. */
    fun choose(c: NNControl, paths: List<String>) = copy(c, paths.map { Uri.fromFile(File(it)) to null }) {}

    /** Removes a control's copies (off the calling thread). */
    fun remove(dir: File) { io.execute { dir.deleteRecursively() } }
}

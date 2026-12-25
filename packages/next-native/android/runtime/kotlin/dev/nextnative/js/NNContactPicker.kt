// navigator.contacts' native half on Android, the twin of ios/Runtime/JS/Web/iOS/NNContactPicker.swift (the API's
// checks live in src/runtime/web/contacts.js): the system's contact picker (ACTION_PICK), no READ_CONTACTS, no prompt.
// The picker grants the app read access to the row the user tapped and nothing else:
//   * e-mail or phone alone (`["email"]`, `["name", "tel"]`…): the e-mail / phone picker; the tapped entry and its
//     contact's name come back (one address or number, where Chrome's own picker returns all of the contact's);
//   * a name only, or e-mails and phones together: the contact picker; the name, and the contact's e-mails and phones
//     when the provider lets the grant read the contact's rows (else empty, with a log line).
// `__nnWeb.contacts(properties, multiple, callback)` resolves a JSON array of {name, email, tel} (each an array; only
// the requested keys), "[]" when the user backs out, InvalidStateError when nothing can show the picker. The framework
// has no multiple-contact pick: `multiple: true` picks one contact.

package dev.nextnative.js

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.util.Log
import dev.nextnative.app.NNActivityResults
import dev.nextnative.app.NNNavigator

object NNContactPicker {
    private var showing = false

    /** Main thread; `done(error, value)` on main. */
    fun pick(keys: List<String>, done: (String?, String) -> Unit) {
        val activity = NNNavigator.activity
        val kinds = keys.filter { it == "email" || it == "tel" }
        val type = when (kinds) { listOf("email") -> Email.CONTENT_TYPE; listOf("tel") -> Phone.CONTENT_TYPE; else -> null }
        val intent = if (type != null) Intent(Intent.ACTION_PICK).setType(type) else Intent(Intent.ACTION_PICK, ContactsContract.Contacts.CONTENT_URI)
        if (showing || activity == null) return done("InvalidStateError", "Unable to open a contact selector")
        showing = true
        val started = NNActivityResults.start(intent) { code, data ->
            showing = false
            val uri = data?.data
            if (code != Activity.RESULT_OK || uri == null) return@start done(null, "[]")
            val out = keys.associateWith { LinkedHashSet<String>() }
            try {
                if (type != null) row(activity, uri, kinds[0], out) else contact(activity, uri, kinds, out)
            } catch (e: Exception) {
                Log.w("next-native", "navigator.contacts: cannot read the picked contact: $e")
                return@start done("InvalidStateError", "Unable to open a contact selector")
            }
            done(null, org.json.JSONArray().put(org.json.JSONObject(out.mapValues { org.json.JSONArray(it.value.toList()) })).toString())
        }
        if (!started) { showing = false; done("InvalidStateError", "Unable to open a contact selector") }
    }

    private fun MutableSet<String>?.put(s: String?) { if (!s.isNullOrEmpty()) this?.add(s) }

    /** An e-mail / phone row the picker granted: its value and its contact's name. */
    private fun row(activity: Activity, uri: Uri, kind: String, out: Map<String, MutableSet<String>>) {
        activity.contentResolver.query(uri, arrayOf(ContactsContract.Data.DISPLAY_NAME, ContactsContract.Data.DATA1), null, null, null)?.use { c ->
            if (c.moveToFirst()) { out["name"].put(c.getString(0)); out[kind].put(c.getString(1)) }
        }
    }

    /** A contact the picker granted: its name, and its e-mails / phones (each once, in the provider's order). */
    private fun contact(activity: Activity, uri: Uri, kinds: List<String>, out: Map<String, MutableSet<String>>) {
        val resolver = activity.contentResolver
        resolver.query(uri, arrayOf(ContactsContract.Contacts.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) out["name"].put(c.getString(0))
        }
        if (kinds.isEmpty()) return
        try {
            val rows = Uri.withAppendedPath(uri, ContactsContract.Contacts.Data.CONTENT_DIRECTORY)
            resolver.query(rows, arrayOf(ContactsContract.Data.MIMETYPE, ContactsContract.Data.DATA1), null, null, null)?.use { c ->
                while (c.moveToNext()) when (c.getString(0)) {
                    Email.CONTENT_ITEM_TYPE -> out["email"].put(c.getString(1))
                    Phone.CONTENT_ITEM_TYPE -> out["tel"].put(c.getString(1))
                }
            }
        } catch (e: SecurityException) {
            Log.w("next-native", "navigator.contacts: the picker grants the contact's name only, not its e-mails / phones (ask for one of them alone: the e-mail or phone picker): $e")
        }
    }
}

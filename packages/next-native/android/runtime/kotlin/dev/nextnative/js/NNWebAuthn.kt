// navigator.credentials' native half on Android, the twin of ios/Runtime/JS/Web/iOS/NNWebAuthn.swift (WebAuthn's checks
// live in src/runtime/web/credentials.js): passkeys through the framework's Credential Manager
// (android.credentials.CredentialManager, Android 14 / API 34+; no AndroidX). The request and the answer are WebAuthn's
// JSON forms, in the Bundles AndroidX Credentials writes (its key strings: providers such as Google Password Manager
// read them), so the provider sees what an app using androidx.credentials sends:
//   create: type androidx.credentials.TYPE_PUBLIC_KEY_CREDENTIAL, credentialData {subtype, requestJson, display info}
//           → CreateCredentialResponse.data[BUNDLE_KEY_REGISTRATION_RESPONSE_JSON];
//   get:    a CredentialOption of that type {subtype, requestJson} → Credential.data[BUNDLE_KEY_AUTHENTICATION_RESPONSE_JSON].
// The provider checks the rp id against the app (Digital Asset Links: https://<rp id>/.well-known/assetlinks.json naming
// the package and its signing certificate) and writes clientDataJSON with the app's origin,
// `android:apk-key-hash:<base64url SHA-256 of the signing certificate>` (the server lists it as an expected origin).
// Below API 34 `supported` is false: PublicKeyCredential is undefined in JS (as a browser without WebAuthn).
// `__nnWeb.webauthn(kind, json, callback)`: "create" / "get" resolve the response JSON or reject with a DOMException
// name; "available" resolves "true" when the device is secured (a screen lock); "cancel" ends the ceremony;
// "supported" answers at once.

package dev.nextnative.js

import android.app.KeyguardManager
import android.content.Context
import android.credentials.CreateCredentialException
import android.credentials.CreateCredentialRequest
import android.credentials.CreateCredentialResponse
import android.credentials.CredentialManager
import android.credentials.CredentialOption
import android.credentials.GetCredentialException
import android.credentials.GetCredentialRequest
import android.credentials.GetCredentialResponse
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import android.util.Log
import dev.nextnative.app.NNNavigator
import org.json.JSONObject

object NNWebAuthn {
    val supported get() = Build.VERSION.SDK_INT >= 34

    /** isUserVerifyingPlatformAuthenticatorAvailable: Credential Manager is there and the device has a screen lock. */
    fun available(context: Context?): Boolean =
        supported && context?.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

    /** Main thread; `done(error, value)` on main. */
    fun start(create: Boolean, json: String, done: (String?, String) -> Unit) {
        if (!supported) return done("NotSupportedError", "The platform authenticator is not available.")
        Api34.start(create, json, done)
    }

    fun cancel() { if (supported) Api34.cancel() }

    /** A new intent to the singleTask activity clears the chooser above it. Credential Manager
     *  can omit its callback in this case. A normal resume can still have a successful result in flight. */
    fun relaunched() { if (supported) Api34.relaunched() }

    /** "androidx.credentials.TYPE_GET_PUBLIC_KEY_CREDENTIAL_DOM_EXCEPTION/androidx.credentials.TYPE_NOT_ALLOWED_ERROR"
     *  → "NotAllowedError"; the framework's own types → NotAllowedError (cancel, no provider, no credential), as Chrome. */
    internal fun domName(type: String): String {
        val dom = Regex("TYPE_([A-Z_]+)_ERROR$").find(type.substringAfterLast('/'))?.groupValues?.get(1)
            ?: return "NotAllowedError"
        return dom.split('_').joinToString("") { it.lowercase().replaceFirstChar(Char::uppercaseChar) } + "Error"
    }

    // (only loaded on API 34+: the framework classes it names exist there)
    private object Api34 {
        const val TYPE = "androidx.credentials.TYPE_PUBLIC_KEY_CREDENTIAL"
        const val SUBTYPE = "androidx.credentials.BUNDLE_KEY_SUBTYPE"
        const val REQUEST_JSON = "androidx.credentials.BUNDLE_KEY_REQUEST_JSON"
        const val PREFER_IMMEDIATELY = "androidx.credentials.BUNDLE_KEY_PREFER_IMMEDIATELY_AVAILABLE_CREDENTIALS"
        const val DISPLAY_INFO = "androidx.credentials.BUNDLE_KEY_REQUEST_DISPLAY_INFO"
        const val USER_ID = "androidx.credentials.BUNDLE_KEY_USER_ID"
        const val USER_DISPLAY_NAME = "androidx.credentials.BUNDLE_KEY_USER_DISPLAY_NAME"
        const val AUTO_SELECT = "androidx.credentials.BUNDLE_KEY_IS_AUTO_SELECT_ALLOWED"
        const val PRIORITY = "androidx.credentials.BUNDLE_KEY_TYPE_PRIORITY_VALUE"
        const val CLIENT_DATA_HASH = "androidx.credentials.BUNDLE_KEY_CLIENT_DATA_HASH"
        const val ICON = "androidx.credentials.BUNDLE_KEY_CREDENTIAL_TYPE_ICON"
        const val REGISTRATION_JSON = "androidx.credentials.BUNDLE_KEY_REGISTRATION_RESPONSE_JSON"
        const val AUTHENTICATION_JSON = "androidx.credentials.BUNDLE_KEY_AUTHENTICATION_RESPONSE_JSON"

        private var signal: CancellationSignal? = null
        private var finish: ((String?, String) -> Unit)? = null

        fun start(create: Boolean, json: String, done: (String?, String) -> Unit) {
            val activity = NNNavigator.activity ?: return done("NotAllowedError", "no activity to show the passkey sheet on")
            if (finish != null) return done("OperationError", "A request is already pending.")
            val manager = activity.getSystemService(CredentialManager::class.java)
                ?: return done("NotSupportedError", "The platform authenticator is not available.")
            val cancel = CancellationSignal()
            signal = cancel // (the ceremony's token: a cancelled one's late answer settles nothing)
            finish = done
            val main = activity.mainExecutor
            try {
                if (create) {
                    val user = JSONObject(json).optJSONObject("user")
                    // (AndroidX's CreatePublicKeyCredentialRequest: candidateQueryData = the request without the
                    // prefer-immediately flag and the display info; the display info is what the sheet shows)
                    val candidate = Bundle().apply {
                        putString(SUBTYPE, "androidx.credentials.BUNDLE_VALUE_SUBTYPE_CREATE_PUBLIC_KEY_CREDENTIAL_REQUEST")
                        putString(REQUEST_JSON, json)
                        putByteArray(CLIENT_DATA_HASH, null)
                        putBoolean(AUTO_SELECT, false)
                    }
                    val data = Bundle(candidate).apply {
                        putBoolean(PREFER_IMMEDIATELY, false)
                        putBundle(DISPLAY_INFO, Bundle().apply {
                            putCharSequence(USER_ID, user?.optString("name").orEmpty())
                            user?.optString("displayName")?.takeIf { it.isNotEmpty() }?.let { putCharSequence(USER_DISPLAY_NAME, it) }
                            putParcelable(ICON, Icon.createWithResource("android", android.R.drawable.ic_lock_lock))
                        })
                    }
                    val request = CreateCredentialRequest.Builder(TYPE, data, candidate)
                        .setAlwaysSendAppInfoToProvider(true).setIsSystemProviderRequired(false).build()
                    manager.createCredential(activity, request, cancel, main, object : OutcomeReceiver<CreateCredentialResponse, CreateCredentialException> {
                        override fun onResult(r: CreateCredentialResponse) = settle(cancel, r.data.getString(REGISTRATION_JSON), null, null)
                        override fun onError(e: CreateCredentialException) = settle(cancel, null, e.type, e.message)
                    })
                } else {
                    val data = Bundle().apply {
                        putString(SUBTYPE, "androidx.credentials.BUNDLE_VALUE_SUBTYPE_GET_PUBLIC_KEY_CREDENTIAL_OPTION")
                        putString(REQUEST_JSON, json)
                        putByteArray(CLIENT_DATA_HASH, null)
                        putBoolean(AUTO_SELECT, true)
                        putInt(PRIORITY, 100)
                    }
                    val option = CredentialOption.Builder(TYPE, data, Bundle(data)).setIsSystemProviderRequired(false).build()
                    val metadata = Bundle().apply {
                        putBoolean("androidx.credentials.BUNDLE_KEY_PREFER_IDENTITY_DOC_UI", false)
                        putBoolean(PREFER_IMMEDIATELY, false)
                    }
                    val request = GetCredentialRequest.Builder(metadata).addCredentialOption(option).build()
                    manager.getCredential(activity, request, cancel, main, object : OutcomeReceiver<GetCredentialResponse, GetCredentialException> {
                        override fun onResult(r: GetCredentialResponse) =
                            settle(cancel, r.credential.takeIf { it.type == TYPE }?.data?.getString(AUTHENTICATION_JSON), null, null)
                        override fun onError(e: GetCredentialException) = settle(cancel, null, e.type, e.message)
                    })
                }
            } catch (e: Throwable) {
                settle(cancel, null, null, e.message)
            }
        }

        private fun settle(token: CancellationSignal, json: String?, type: String?, message: String?) {
            if (token !== signal) return
            val done = finish ?: return
            finish = null
            signal = null
            if (json != null) return done(null, json)
            Log.w("next-native", "passkey: ${type ?: "no response JSON"}: ${message ?: ""}")
            // cancel / no credential: Chrome's NotAllowedError text (the JS side); a provider's reason after it
            val user = type?.endsWith("TYPE_USER_CANCELED") == true || type?.endsWith("TYPE_NO_CREDENTIAL") == true
            done(if (type == null) "UnknownError" else domName(type), if (user) "" else message ?: "")
        }

        fun relaunched() {
            val done = finish ?: return
            cancel()
            done("NotAllowedError", "")
        }

        /** Disarm the callback before cancellation, including any result delivered during cancel(). */
        fun cancel() {
            val token = signal
            signal = null
            finish = null
            token?.cancel()
        }
    }
}

// `next-native/auth` signInWithApple on Android (docs/guides/sign-in-with-apple.md;
// the twin of ../ios/AppleSignInModule.swift, which shows the native sheet). Android has no Sign in with Apple of its
// own: the call runs Apple's web flow in the system browser (the Auth Tab, NNSystemSignIn.openFor) with the app's
// Services ID and a `redirect_uri` on the app's server whose route is wrapped in withNativeSignIn. Apple POSTs the answer
// there (form_post); the helper seals it with the flow's key (in the mark) and redirects to the app's scheme; this module
// opens the seal itself (AES-256-GCM, the key never left the app but in `state`) and resolves the form's fields, which
// apple.native.ts maps to the native credential's shape. The authorize URL is made in JS (apple.ts authorizeURL).
// credentialState: 'unknown' (no client-side check off iOS); isAvailable: false (no native sheet).

package dev.nextnative.modules.applesignin

import android.app.Activity
import android.util.Base64
import dev.nextnative.app.NNSystemSignIn
import dev.nextnative.model.NNJSON
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNPromise
import java.net.URI
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class AppleSignInModule(private val context: NNModuleContext) : NNModule {
    companion object {
        const val moduleName = "AppleSignIn"
        private const val B64 = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

        /** The sealed form's fields (`seal` in src/auth/server.ts: base64url(iv ‖ AES-256-GCM(JSON {p, t, o, f}))). */
        fun open(sealed: String, key: String): Map<String, String>? = try {
            val b = Base64.decode(sealed, B64)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(Base64.decode(key, B64), "AES"), GCMParameterSpec(128, b, 0, 12))
            val form = NNJSON.asObject(NNJSON.parse(cipher.doFinal(b, 12, b.size - 12)))
            (form?.get("f") as? List<*>)?.mapNotNull { (it as? List<*>)?.takeIf { p -> p.size == 2 } }
                ?.associate { it[0].toString() to it[1].toString() }
        } catch (e: Exception) { null }
    }

    private var pending: NNPromise? = null

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            "isAvailable" -> promise.resolve(false)
            "credentialState" -> promise.resolve("unknown")
            "signIn" -> signIn(args.firstOrNull() as? Map<*, *> ?: emptyMap<String, Any?>(), promise)
            else -> promise.reject("E_NO_METHOD", "AppleSignIn.$method does not exist")
        }
    }

    private fun signIn(o: Map<*, *>, promise: NNPromise) {
        val web = o["web"] as? Map<*, *>
        val url = o["url"] as? String
        val back = web?.get("redirectURI") as? String
        if (url == null || back == null) return promise.reject("ERR_NOT_CONFIGURED",
            "Android has no native Sign in with Apple: pass web: { clientId: <your Services ID>, redirectURI: <an https route of your server wrapped in withNativeSignIn> } (docs/guides/sign-in-with-apple.md)")
        if (pending != null) return promise.reject("ERR_BUSY", "a Sign in with Apple flow is already open")
        val activity: Activity = context.activity ?: return promise.reject("ERR_REQUEST_FAILED", "no activity to open the browser from")
        var key: String? = null
        pending = promise
        key = NNSystemSignIn.openFor(activity, url, back) { answer ->
            pending = null
            val sealed = answer?.let { a -> (URI(a).rawQuery ?: "").split('&').firstOrNull { it.startsWith("${NNSystemSignIn.SEALED_PARAM}=") }?.substringAfter('=') }
            when {
                answer == null -> promise.reject("ERR_REQUEST_CANCELED", "the user canceled the authorization attempt")
                sealed == null -> promise.reject("ERR_INVALID_RESPONSE", "the server's answer is not a sealed form: is the redirectURI's route wrapped in withNativeSignIn?")
                else -> open(sealed, key ?: "")?.let { promise.resolve(mapOf("web" to it)) }
                    ?: promise.reject("ERR_INVALID_RESPONSE", "the sealed answer did not open with this flow's key")
            }
        }
        if (key == null) { pending = null; promise.reject("ERR_REQUEST_FAILED", "no browser could open Apple's sign-in") }
    }
}

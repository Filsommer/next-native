// `@next-native/core/app-store` on Android (SPEC §14; the twin of ../ios/AppStoreModule.swift): Play's In-App Review
// prompt, the app's Play Store page and the app's page in Settings (ACTION_APPLICATION_DETAILS_SETTINGS).
//
// The review prompt needs Play's library (com.google.android.play:review and its pinned closure: Play services' tasks /
// basement and AndroidX, cli/android/play-review.ts), linked with its glue (play/NNPlayReview.kt) only into a release
// build whose code calls requestReview (compiler/native-use.ts `review`), so other apps and debug shells carry none of
// it. Found by name here: without it requestReview resolves false (Play shows nothing to a sideloaded debug build
// anyway: only to an app installed from Play).

package dev.nextnative.modules.appstore

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.util.Log
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNPromise

/** The review prompt's implementation (play/NNPlayReview.kt, when linked): `done(true)` once Play took the request. */
interface NNStoreReview {
    fun request(activity: Activity, done: (Boolean) -> Unit)
}

class AppStoreModule(private val context: NNModuleContext) : NNModule {
    companion object {
        const val moduleName = "AppStore"
        private const val TAG = "next-native"
        private val review: NNStoreReview? by lazy {
            try {
                Class.forName("dev.nextnative.modules.appstore.NNPlayReview").getDeclaredConstructor().newInstance() as NNStoreReview
            } catch (e: ReflectiveOperationException) {
                null
            }
        }
    }

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            "requestReview" -> {
                val activity = context.activity ?: return promise.resolve(false)
                val r = review ?: run {
                    Log.i(TAG, "app-store: requestReview: no Play In-App Review in this build (it is linked into a release that calls requestReview)")
                    return promise.resolve(false)
                }
                r.request(activity) { promise.resolve(it) }
            }
            "storeUrl" -> promise.resolve("https://play.google.com/store/apps/details?id=${context.context.packageName}")
            "openSettings" -> {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.context.packageName, null))
                val activity = context.activity
                if (activity != null) activity.startActivity(intent)
                else context.context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(null)
            }
            else -> promise.reject("E_NO_METHOD", "AppStore.$method does not exist")
        }
    }
}

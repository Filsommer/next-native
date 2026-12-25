// Play In-App Review for @next-native/core/app-store (../AppStoreModule.kt finds this class by name): compiled in, with
// com.google.android.play:review and its closure, only when a release build's code calls requestReview
// (cli/android/play-review.ts). Play decides whether the sheet shows (never for an app not installed from Play, a quota
// per user) and never says whether it did, so `done(true)` means Play took the request; a failed request (no Play
// Store, an old one) is false.

package dev.nextnative.modules.appstore

import android.app.Activity
import com.google.android.play.core.review.ReviewManagerFactory

class NNPlayReview : NNStoreReview {
    override fun request(activity: Activity, done: (Boolean) -> Unit) {
        val manager = try { ReviewManagerFactory.create(activity) } catch (e: RuntimeException) { return done(false) }
        manager.requestReviewFlow().addOnCompleteListener { info ->
            if (!info.isSuccessful || activity.isFinishing) return@addOnCompleteListener done(false)
            manager.launchReviewFlow(activity, info.result).addOnCompleteListener { done(true) }
        }
    }
}

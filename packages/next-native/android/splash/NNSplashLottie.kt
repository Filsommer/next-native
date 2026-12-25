// A Lottie splash intro (SPEC §4.12), the twin of ios/Splash/NNSplashLottie.swift: compiled into the shell only for an
// app whose splash.animation is a Lottie JSON, with lottie-android's LottieDrawable (and what it needs of okio and
// AndroidX, no AppCompat: src/cli/android/lottie.ts). app/NNSplash finds it by name. Its first frame shows once created
// (the launch image's picture); it plays once and keeps its last frame.

package dev.nextnative.splash

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.content.Context
import android.widget.ImageView
import com.airbnb.lottie.LottieCompositionFactory
import com.airbnb.lottie.LottieDrawable
import dev.nextnative.app.NNSplashPlayer

class NNSplashLottie(context: Context, raw: Int) : NNSplashPlayer {
    private val drawable = LottieDrawable()
    override val view = ImageView(context)

    init {
        LottieCompositionFactory.fromRawResSync(context, raw).value?.let { drawable.setComposition(it) }
        drawable.repeatCount = 0
        view.scaleType = ImageView.ScaleType.FIT_CENTER
        view.setImageDrawable(drawable)
    }

    override fun play(done: () -> Unit) {
        if (drawable.composition == null) return done()
        drawable.addAnimatorListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: Animator) = done()
        })
        drawable.playAnimation()
    }
}

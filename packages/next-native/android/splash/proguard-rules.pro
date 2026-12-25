# A Lottie splash intro (android/splash/NNSplashLottie.kt): app/NNSplash creates the player by name; LottieDrawable's
# classes stay as R8 finds them used. AppCompat (LottieAnimationView's) and AndroidX's other parts are not linked.
-keep class dev.nextnative.splash.NNSplashLottie { <init>(android.content.Context, int); }
-dontwarn androidx.**
-dontwarn com.airbnb.lottie.**
-dontwarn okio.**
-dontwarn org.codehaus.mojo.animal_sniffer.**

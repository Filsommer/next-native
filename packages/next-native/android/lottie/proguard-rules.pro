# The component Lottie player (android/lottie/NNLottieView.kt): render/NNLottieHost creates it by name; LottieDrawable's
# classes stay as R8 finds them used. AppCompat (LottieAnimationView's) and AndroidX's other parts are not linked.
-keep class dev.nextnative.lottie.NNLottieView { <init>(kotlin.jvm.functions.Function1, kotlin.jvm.functions.Function0); }
-dontwarn androidx.**
-dontwarn com.airbnb.lottie.**
-dontwarn okio.**
-dontwarn org.codehaus.mojo.animal_sniffer.**

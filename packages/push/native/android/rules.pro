# play-services-basement 18.9.0's GoogleApiAvailabilityLight.getErrorResolutionPendingIntent (Play services' "update /
# enable Google Play services" resolution UI) references androidx.core.app.PendingIntentCompat (androidx.core 1.10+),
# but its closure resolves androidx.core 1.9.0 (Gradle; Lottie's splash pins 1.9.0 too). FCM never calls it: R8 drops
# the method.
-dontwarn androidx.core.app.PendingIntentCompat

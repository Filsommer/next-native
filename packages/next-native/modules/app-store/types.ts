// `@next-native/core/app-store` (SPEC §14): the store's rating prompt, the
// app's store page and the app's page in the system Settings, which no web API covers (expo-store-review,
// expo-linking's openSettings). TypeScript resolves the package's "types" condition to this file; bundles get
// index.native.ts (islands, condition "next-native") or index.web.ts (Next's web build and web islands: in a
// next-native web island it calls the native module through the shell).
//
// iOS: StoreKit's review prompt (+[SKStoreReviewController requestReviewInScene:], StoreKit loaded on first use: no
// launch cost), UIApplication.openSettingsURLString. Android: Play In-App Review
// (com.google.android.play:review and its pinned closure, linked only into a release whose code calls requestReview:
// cli/android/play-review.ts), Settings.ACTION_APPLICATION_DETAILS_SETTINGS.

/**
 * Asks the store to show its rating prompt over the app. The store decides whether it shows and never says whether it
 * did or what the user chose. iOS: at most three times in 365 days per user in an App Store build, every time in a
 * debug build (nothing is sent), never in a TestFlight build. Android: only in an app installed from Play, within
 * Play's quota; a debug shell has no Play library (nothing shows there either). Resolves true when the request went to
 * the store, false where none can take it: a browser, a debug shell or a device without the Play Store on Android, no
 * foreground window on iOS. Call it after a moment of success, not from a button (it may show nothing: link
 * storeUrl() for a "Rate us" button).
 */
export declare function requestReview(): Promise<boolean>;
/**
 * The app's store page, to rate or share the app: iOS `https://apps.apple.com/app/id<id>` from next-native.config.json
 * `updates.ios.appStoreId` (null without it: a bundle id does not name an App Store page); Android
 * `https://play.google.com/store/apps/details?id=<applicationId>`; null in a browser.
 */
export declare function storeUrl(): Promise<string | null>;
/**
 * Opens the app's own page in the system Settings (its permissions, notifications, language), e.g. after the user
 * denied a permission. iOS: UIApplication.openSettingsURLString; Android: Settings.ACTION_APPLICATION_DETAILS_SETTINGS.
 * Resolves once it opened; rejects with code E_UNAVAILABLE in a browser (no page can open the system's settings).
 */
export declare function openSettings(): Promise<void>;

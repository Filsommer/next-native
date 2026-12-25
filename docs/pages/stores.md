# App Store and Google Play

To publish, next-native builds a signed file (verified with your developer key) on your computer, and you upload it yourself. Nothing uploads automatically, and your website stays untouched.

Before building:

- Pick your [app IDs](config.md), since you can’t change them after publishing.
- Set `serverUrl` in [Hosting](hosting.md) if your app uses a server.
- Set up [over-the-air updates](updates.md) so you can ship fixes without a store review.

If your app runs without a server, leave off `--server-deployment` below.

## App Store

You need a Mac with Xcode and an Apple Developer account.

1. Create the app in App Store Connect matching `ios.bundleId`.
2. Set `ios.teamId` to your Apple team and sign in to Xcode.
3. Build the archive:

```sh
npx next-native build ios --archive --server-deployment
```

4. Upload the `.ipa` with Apple’s Transporter app and test in TestFlight.

If signing fails, check that your team and capabilities match in your Apple Developer account.

## Google Play

1. Create the app in Play Console matching `android.applicationId`.
2. Create an upload key, back it up, and set `android.signing.keystore` (its path) and `android.signing.alias` (its name).
3. Put the password in `NN_KEYSTORE_PASS`, and `NN_KEY_PASS` if the key uses another password.
4. Android App Bundles (`.aab`) require bundletool. If it’s missing from your Gradle cache, download `bundletool-all-<version>.jar` from [Google’s bundletool releases](https://github.com/google/bundletool/releases). Set `NN_BUNDLETOOL_CP` to the full path of that JAR in the shell where you build.
5. Build the bundle.

```sh
npx next-native build android --release --aab --server-deployment
```

6. Upload the `.aab` to a testing track and install it from Play.

Because Play re-signs your app with its own certificate, test sign-in and website links on the Play-installed build.

## Every new version

Increase `build` in `next-native.config.json` before each upload or the store rejects it (`version` is what users see).

Check the flows that tend to break: signing in, sending a form, tapping a notification, launching offline, and updating from the previous release.

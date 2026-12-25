# Link association checks

[Read the guide](../pages/navigation.md).

Compare the paths in both association files with the app config. Verify the Play signing certificate as well as the local certificate. Tap an included and an excluded path after a fresh install and again while the app is running.

Serve the association files as JSON under `/.well-known/` on each HTTPS host without redirects. Test iOS by tapping a link in Notes. Typing it in Safari stays on the web. Check `adb shell pm get-app-links <package>` on Android. Before Android 15 an excluded path can reach the app before the browser opens. Keep debug fingerprints off production domains.

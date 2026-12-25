# Passkey regression checks

[Read the guide](../pages/sign-in.md).

Compare registration and authentication using each distribution certificate. Test denial and cancellation, then start a second request. Check that an unrelated domain cannot request the credential.

Verify the exact origin in `clientDataJSON`. iOS uses `https://<rp-id>`. Android uses `android:apk-key-hash:<base64url SHA-256 of signing certificate>`. Include Play’s signing certificate for Play installs. Test in a native Client Component on iOS 17+ or Android 14+. Offer an explicit sign-in button. A cancelled request can reject with `NotAllowedError`.

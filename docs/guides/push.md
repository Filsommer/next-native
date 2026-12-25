# Push delivery checks

[Read the guide](../pages/push.md).

## 7. How it behaves

Check matching core and push versions. Test registration, token replacement, notification taps from a closed app and removal on sign-out. Verify an Android notification channel and both APNs environments. A provider probe with a fake token cannot verify delivery. See [sender and storage details](../../packages/next-native/skill/next-native/references/push.md).

Ask permission from a button. After denial on iOS, direct users to Settings. Match `apns.topic` and `fcm.applicationId` to the installed IDs to avoid `TopicMismatch`. Persist subscriptions outside the deployment directory and associate them with the authenticated user. Test the notification’s `navigate` route with the process stopped.

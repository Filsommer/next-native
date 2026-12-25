# Over-the-air updates

Once your app is installed, it can pick up changes straight from your Next.js deployment, without a new store release. When you deploy your website, the app gets the new pages, styles and JavaScript too: right away, after asking the user, or the next time it starts.

Changes to native parts still need a [store release](stores.md): Swift or Kotlin code, new permissions, the app icon and some updates to next-native itself.

## Set up signing

Signing lets the app verify that an update really came from you. Set this up once before your first store release:

1. Configure `serverUrl` as shown in [Hosting](hosting.md).
2. Generate a key pair:

```sh
npx next-native ota keygen
```

3. Commit `next-native.config.json`, which now holds the public key.
4. Back up the private key from `~/.next-native/keys/` and add it to your host as a secret build variable named `NN_OTA_SIGNING_KEY`.

Never commit the private key. If you lose it, you can only update users through a new store release, and apps shipped without a public key can’t receive over-the-air updates at all.

## Send an update

Deploy your website as usual. To check a build locally before deploying:

```sh
npx next build
npx next-native ota verify
```

Look for `signed by` on each platform. Once deployed, an online app shows the change immediately, prompts to update, or loads it on the next launch.

## Forms from older versions

Someone might have a form open while you deploy. For it to keep working, every build and server must share the same Server Actions key. next-native derives one from your signing key automatically unless you set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` yourself.

Moving or renaming a Server Action can still break older versions, so handle those changes carefully.

## If an update breaks the app

If a new update crashes in the first few seconds after startup, the next launch rolls back to the previous version. After a second crash, the app skips that update until you ship a newer one.

Automatic rollback only catches ordinary crashes in those first seconds. It doesn’t see the OS closing the app for using too much memory or hanging, native crashes on Android 10, or crashes on iOS when another crash reporter handles them first.

If an update breaks in one of those ways, publish a rollback build with `npx next-native ota sign --rollback` (below) or ship a fixed build. Check `next-native OTA` in the phone’s device log to see what happened, because your server isn’t notified.

## Go back to an earlier version

Re-deploying old files alone won’t work because the app only accepts a newer build. Rebuild the older code so it’s signed as a new update.

If you still have the old `.next` folder, restore it and re-sign it before deploying:

```sh
npx next-native ota sign --rollback
npx next-native ota verify
```

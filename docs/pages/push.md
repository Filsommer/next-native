# Push notifications

Push notifications reach people when your app is closed. The app asks permission, your server stores who to notify, and Apple or Google delivers the alert.

You need an Apple Developer account for iPhone and a Firebase project for Android.

## Install

```sh
npm install --save-exact @next-native/core @next-native/push
```

Keep both packages on the same version and rebuild the app afterwards.

## Ask for permission

```tsx
"use client"
import { isSupported, Notification } from "@next-native/push/client"
import { useState } from "react"

export default function Notifications() {
  const [status, setStatus] = useState("")
  async function enable() {
    if (!isSupported()) return setStatus("Open the mobile app")
    try {
      setStatus(await Notification.requestPermission())
    } catch {
      setStatus("Couldn’t request notifications")
    }
  }
  return <button onClick={enable}>{status || "Allow order alerts"}</button>
}
```

On your website `isSupported()` returns `false`. On iPhone the prompt appears only once, so ask at a natural moment, like after an order.

## Set up iPhone

In your Apple Developer account, enable Push Notifications for your app ID and create an Apple Push Notification service (APNs) key. Give your server that key, its key ID and your team ID, using your app’s bundle ID as the topic.

## Set up Android

Set `android.applicationId` in [`next-native.config.json`](config.md) beside `package.json`. Create the file if needed, or merge this setting into your existing config. Replace the example with your app’s ID.

```json
{ "android": { "applicationId": "com.example.postbox" } }
```

1. In Firebase, register an Android app with that exact ID.
2. Download `google-services.json` and place it beside `next-native.config.json`.
3. Generate the Android files.

```sh
npx next-native push android
```

4. Give your server a Firebase service account that can send messages.

Run `npx next-native push check` to verify both platforms without sending a message.

## Save the subscription

Once allowed, call `pushManager.subscribe()` from the client package, send the result to your server and save it with the signed-in user. Do this on every launch because it can change.

Delete it when someone signs out, or the next person on that phone gets their alerts.

## Send a notification

Use `@next-native/push/server` on your server. It needs Node.js (Node 22.13 or later for the built-in SQLite store). Non-Node hosts like Cloudflare Workers can’t send to iPhones, so run sending elsewhere.

Always test on a real phone with the app closed.

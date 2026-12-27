# Quick start

Run a Next.js app on iPhone or Android, then edit a page and see it update live.

Using an AI agent? [Copy the setup prompt](agents.md) and let it run these steps.

## Before you start

You need Node.js 24, or a recent release of 20 or 22. You can build Android apps on macOS, Windows and Linux. iPhone apps need a Mac.

### Existing app

Your project needs the App Router and these versions:

- Next.js `>=16.4.5 <16.6`
- React and React DOM `^19.3`, both on the same version
- Node.js `^20.19.0 || >=22.12.0`

If you need to upgrade first, do that on its own and check that your website still works. Pages Router pages must move to `app/` before they appear in the app.

### iPhone

You need a Mac with Xcode 26 or 27. Open Xcode once, then install an iOS simulator under Settings → Components.

### Android

You need Android Studio, on macOS, Windows or Linux. In SDK Manager, install SDK Platform 36, Build Tools 36, Platform Tools and NDK 27.1.12297006. After that, create an emulator in Device Manager and start it.

- **Windows:** keep the project in a short path like `C:\dev\my-app`. Google’s Android tools can’t open very long ones.
- **Linux:** install `zip` and `unzip`, and turn on KVM so the emulator runs fast.

## Install

### New app

This creates a Next.js project with `create-next-app` and adds next-native to it.

```sh
npx @next-native/core create my-app
cd my-app
```

### Existing app

Run these in the folder with your Next.js config so `init` can add next-native to it.

```sh
npm install @next-native/core
npx next-native init
```

Your website stays unchanged. To find code that won’t work natively, run `npx next-native check`. It’s also worth reading about [your layouts](navigation.md#your-layouts-shape-the-app), because they decide how native the app feels.

## Open it in a simulator or emulator

First, check that everything is installed. `doctor` tells you how to fix what’s missing:

```sh
npx next-native doctor
```

Then start the app with `dev`. The first run can take a few minutes, because it builds the app from scratch.

### iPhone

```sh
npx next-native dev ios
```

### Android

```sh
npx next-native dev android
```

If several emulators are running, pass `--device` with a name from the list.

In a new app, tap **Next page** to see a native screen change, or **Pick a photo** to open the photo picker.

## Make a change

Leave `dev` running, edit some text in `app/page.tsx` and save. The app updates right away.

Your website runs at the same time, usually at `http://localhost:3000`. If `npm run dev` is already open, next-native uses that one.

Nothing happening? See [Troubleshooting](troubleshooting.md).

## Try it on your phone

Simulators cover most work, but a real phone shows how the app actually feels. We’re also building an app like Expo Go so you can skip this setup later.

### iPhone

1. Sign in to Xcode with your Apple account.
2. Connect your iPhone, unlock it and trust the Mac.
3. Turn on Developer Mode under Settings → Privacy & Security.
4. Put both on the same Wi-Fi, stop `dev` with Ctrl+C and run:

```sh
npx next-native dev ios --device
```

When the app opens, allow access to the local network. Apple also checks who built the app, which is called code signing. If that step fails, set your own `ios.bundleId` and `ios.teamId` in [Configuration](config.md).

### Android

1. Turn on USB debugging in Developer options.
2. Connect your phone, unlock it and allow debugging. If it asks to install via USB, tap Install.
3. Stop `dev` with Ctrl+C and run:

```sh
npx next-native dev android --device
```

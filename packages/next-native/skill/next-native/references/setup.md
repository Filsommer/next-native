# Set up next-native

next-native runs a Next.js App Router app as a native iPhone and Android app, from the same code as the website.
Do these steps yourself and show the user the app running at the end.

## 1. Find out what to set up

If the current folder has a Next.js app, add next-native to it. If it has no project, create a new app.
Ask the user if you can't tell. On macOS, ask whether to start with iPhone or Android, unless they already said. On Windows and Linux, start with Android.

Keep the user's uncommitted changes. Ask before you upgrade packages, install system tools or use a real phone.
Don't deploy or upload anything.

## 2. Check the tools

* Node 24, or a recent version of 20 or 22.
* iPhone: a Mac with Xcode 26 or 27 and an iOS simulator.
* Android (macOS, Windows and Linux): Android Studio and an emulator. On Windows, keep new apps in a short path like `C:\dev\my-app`.

## 3. Install

For a new app, run this in a folder that isn't inside another project:

```sh
npx @next-native/core create my-app
cd my-app
```

For an existing app, check that it uses the App Router and that its Node, Next.js and React versions match
`npm view @next-native/core engines peerDependencies`. Install with the project's own package manager, then run `init`:

```sh
npm install @next-native/core
npx next-native init
```

## 4. Read the skill

The installed package has instructions for its exact version in `node_modules/@next-native/core/skill/next-native/SKILL.md`.
Read that file now, and the pages it links to when you need them.

## 5. Check the project

```sh
npx next-native doctor
npx next-native check
```

`doctor` looks at the tools and versions. `check` looks for code that needs attention in the app.

## 6. Start the app

Keep this command running. For the iPhone simulator:

```sh
npx next-native dev ios
```

For Android, find the emulator's name with `adb devices -l` and use it here. If you can't tell which device is the
emulator, stop and ask, because the command could pick a phone:

```sh
npx next-native dev android --device emulator-5554
```

## 7. Look at the first screen

In a second terminal:

```sh
npx next-native inspect --visible
```

Then tell the user what opened, which parts use a WebView, and which file they can edit to see a change.

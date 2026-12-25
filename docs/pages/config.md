# Configuration

App settings live in `next-native.config.json`, next to your Next.js config. Your website ignores this file. Every setting is optional, so you can start without the file and add it when you need something:

```json
{
  "name": "Notes",
  "initialRoute": "/notes",
  "ios": { "bundleId": "com.example.notes" },
  "android": { "applicationId": "com.example.notes" }
}
```

`bundleId` and `applicationId` identify your app in each store, so use your own. After a change, restart `dev`. Permissions, app IDs, icons and signing also need a new build of the app.

## Your app

| Key | What it does |
| --- | --- |
| `name` | Label under the app icon. |
| `icon` | App icon path, or separate `ios` and `android` paths. |
| `splash` | Image and background shown while launching. |
| `version` | Version people see in the store. `"1.0"` by default. |
| `build` | Number you increase for each upload. Starts at 1. |
| `ios` | `bundleId` and `teamId`. `minIOS` is `"17.0"` by default. |
| `android` | `applicationId` and `signing`. `minSdk` is 29 by default, which is Android 10. |
| `permissions` | Why you need the [camera, location](device-apis.md), microphone or motion sensors. |
| `devAppName` | Name of the development app. `false` keeps your normal one. |
| `devIconBadge` | Set to `false` to hide the development icon badge. |

## Screens

| Key | What it does |
| --- | --- |
| `initialRoute` | First page people see when the app opens. `/` by default. |
| `routes` | How a route opens, like [as a sheet](presentation.md#open-a-page-as-a-sheet). |
| `presentation` | How popups look in the whole app. You can still choose per popup. |
| `prefetch` | Loads visible links early. `"tabs": true` loads the other tabs too. |
| `virtualList` | `auto`, `on` or `off` for [long lists](lists.md). |
| `launchSnapshot` | Shows the last screen on launch. Leave off if screens show private data. |

## Server and links

| Key | What it does |
| --- | --- |
| `serverUrl` | Your [Next.js server](hosting.md) address for released builds. |
| `updates` | Public keys for [over-the-air updates](updates.md). |
| `bake` | Which pages ship inside the app. Without a server, all of them. With one, only the parts that don’t change. |
| `links` | [Website links](navigation.md#open-website-links-in-the-app) that open the app. |
| `signIn` | Providers using the [system browser](sign-in.md). |
| `passkeys` | Domains for [passkeys](sign-in.md#use-a-passkey). |

## Compatibility

Only needed when something [doesn’t work](troubleshooting.md).

| Key | What it does |
| --- | --- |
| `dom` | Components that run in a WebView. |
| `aliases` | Replaces an import in the app. |
| `islands` | `webApis` keeps browser APIs the build would drop. |
| `reactCompiler` | Overrides Next.js’s React Compiler setting. |
| `inspector` | `editor` that opens when you pick a file in the app. |
| `bench` | Marks screens for benchmarks. |

## Screen rotation

Phones stay in portrait by default. This setting lives in your [web app manifest](https://nextjs.org/docs/app/api-reference/file-conventions/metadata/manifest), not here. To allow rotation, add `"orientation": "any"` to `app/manifest.json` and build the app again.

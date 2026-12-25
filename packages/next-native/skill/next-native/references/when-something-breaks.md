# When something breaks

Reproduce the failure on the website first. In the native app, capture the first error and the smallest
interaction that fails. Run `npx next-native doctor` and `npx next-native check --all` in the app. A Next
production build gives the checker more client references. A clean check can still miss a library's own
exception or a gesture it never receives. Restart dev after editing next-native.config.json.

## 1. Isolate a frozen widget

Pigeon can show map attribution while a drag does nothing. Put the import, state and callbacks in one
client file. Add `"use web"` just below `"use client"`. Check that dragging changes the map center.
The same pattern keeps a color picker and its live preview together while the form around them stays native.

```tsx
"use client"
"use web"
import { useState } from "react"
import { HexColorPicker } from "react-colorful"

export default function ThemeColor() {
  const [color, setColor] = useState("#3851ba")
  return <><HexColorPicker color={color} onChange={setColor} /><output>{color}</output></>
}
```

A web island has its own React tree. Pass serializable data,
keep providers it needs inside it and use a Server Action for a server mutation. For live messages between
trees use BroadcastChannel with a private app-specific channel name. Close it on unmount.

## 2. Override the module decision

Choose just the line you need from this example. Put it under `dom` in next-native.config.json.

```json
{
  "dom": {
    "web": ["@fluent/react"],
    "native": ["./app/chart.tsx"],
    "browser": ["./lib/analytics.ts", "@acme/*", "!@acme/ui", "!@sentry/*"],
    "unshim": ["sonner"]
  }
}
```

* A package in `web` moves the client component that uses it to web. A local file selects that file.
  A provider around the app can move a large subtree. Prefer a leaf.
* Use `native` for a verified false positive. It suppresses automatic DOM findings even when an app
  component reaches a DOM helper. It supplies no APIs. Explicit web wins. Check
  `next-native.web-islands.json` for a recorded decision before retesting.
* If an SDK reads `window.document` as it loads, try `browser`. It supplies the runtime's limited browser
  globals. A leading `!` removes a binding, including a built-in one. Last match wins. Test event delivery
  as well as startup. A DOM widget needs the first rung.
* Use `unshim` to try the installed package in place of its native adapter. Normal DOM scanning still runs.
  To ship your own adapter, use an alias.

## 3. Replace an import for native builds

```json
{ "aliases": { "@acme/chart": "./native/chart.tsx", "@acme/chart/data": "./native/data.ts" } }
```

Match the exports the caller uses. The longest import prefix wins. Subpaths keep their suffix, so a file
target may need separate entries for subpaths. Avoid importing the same alias back from its replacement.
For one app file, keep `Chart.tsx` for Next and put the native implementation beside it in
`Chart.native.tsx`. Test the browser build too.

## 4. Retry a failed first render

For an intermittent native render error that the DOM scan misses, name the client entry rendered by a
Server Component. Use a small wrapper if the component is currently just JSX inside another client component.

```json
{ "dom": { "webOnError": ["./app/translation.tsx"] } }
```

This ships a second copy for the web island. Check the module and export in the warning. Development
also logs the original error and stack. Only that mount retries once. After a successful commit, render
errors still reach the usual parent or segment boundary. An import that kills startup, an effect, a click,
an async rejection or a silent freeze needs a different rung. Keep renders pure. Verify a successful
native mount too.

## 5. Open a complete page

```json
{ "serverUrl": "https://example.com", "routes": { "/map/**": "browser", "/map/edit": "push" } }
```

A normal in-app navigation opens the deployed Next page in the system browser. Try a link with a query and
fragment, Back, and a signed-out browser. The browser has its own session. The app still has to build and
handle cold launches. The shell must support this presentation.

## 6. Native integrations and dependency patches

For a device feature see [native code](device-and-native-code.md). Use a view override for a component,
`hasNative` and `callNative` for a module, and `NNTabBarCustomizing` only for the tab bar. Rebuild both shells.
OTA can deliver compatible JS and web assets to a shell with the necessary capabilities.

If the dependency itself needs a fix, pin the failing version and patch the files the app actually resolves.
For example, `@fluent/react@0.15.2` ships both ESM and CommonJS. Preserve markup sanitization. Include a
regression test and an upstream issue or a removal condition.

* **npm**: run `npm install patch-package`. Edit the installed dependency in `node_modules`, then run
  `npx patch-package @fluent/react`. Add `patch-package --error-on-fail` to `postinstall`, preserving existing
  steps. Commit the generated patch in `patches/`, package.json and the lockfile. Verify with `npm ci`
  in a clean checkout with lifecycle scripts enabled.
* **pnpm**: run `pnpm patch @fluent/react@0.15.2`, edit the temporary directory printed by pnpm, then run
  `pnpm patch-commit <directory>` with that path. Commit the generated patch, the `patchedDependencies`
  change in the workspace or package manifest, and pnpm-lock.yaml. Verify with
  `pnpm install --frozen-lockfile` in a clean checkout.

A dependency patch can affect the website too. Exercise the original failure in a production build on
both platforms and the website. Remove the patch and its metadata when the upstream fix passes the test.

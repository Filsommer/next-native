# Troubleshooting

First check whether the same thing breaks on your website, because if it does, the bug isn’t specific to next-native.

When a problem only shows up in the app, run these two commands in a second terminal while `dev` is running:

```sh
npx next-native check --all
npx next-native inspect --visible
```

`check` flags code that won’t run natively, and `inspect` prints what’s currently on screen. Inside the app, tap **NN → Inspect** and tap any element to see which file rendered it.

## The screen is blank

- Check the first error printed in the terminal running `dev`.
- Open the URL from that terminal in your phone’s browser. If it won’t load, your phone can’t reach your computer, so verify both are on the same Wi-Fi.
- On iPhone, make sure the app has Local Network access under Settings → Privacy & Security.

## My changes don’t show up

Make sure `dev` is still running. Whenever you edit `next-native.config.json` or native Swift/Kotlin code, restart `dev` so it picks up the change.

## The page has no styles

Verify that your root layout imports your stylesheet. See [Styling](styling.md#if-a-style-is-missing) for more checks.

## The whole screen is a WebView

Tap **NN → Highlight**. If a single red outline wraps the entire page, a component near the top needs a browser and pulls everything inside it into a WebView. That’s usually a provider in your root layout.

- Move the browser-only library import down to the specific component that uses it.
- If the provider is only needed on your website, put a `.native.tsx` file beside it that returns `children` unchanged so the app skips it.

## A component doesn’t work

Try these steps in order and stop once it works. Restart `dev` after changing `next-native.config.json`.

### Run it in a WebView

This is the fastest fix for anything that depends on a real browser. Put the component in its own file with `"use web"` at the top:

```tsx
"use client"
"use web"
import { useRef } from "react"

export default function Stamp() {
  const ref = useRef<HTMLCanvasElement>(null)
  function draw() {
    ref.current?.getContext("2d")?.fillRect(8, 8, 32, 32)
  }
  return (
    <>
      <button onClick={draw}>Stamp</button>
      <canvas ref={ref} width={48} height={48} />
    </>
  )
}
```

Only this component runs in a browser, while the rest of the page stays native.

If the component comes from a third-party package, list the package in `next-native.config.json` instead:

```json
{ "dom": { "web": ["some-package"] } }
```

### Use a different version in the app

Keep `Chart.tsx` for your website and add `Chart.native.tsx` with the same exports so the app loads the second file instead.

### Open the page in the browser

As a last resort, you can open a whole route in the phone’s browser. This requires a `serverUrl`, and users may need to sign in again there:

```json
{ "routes": { "/editor/**": "browser" } }
```

## The first download

On your first launch, the CLI downloads the prebuilt native runtime for your version, verifies it and caches it for your other projects. Most people never need to touch this.

If your network blocks GitHub, set `NN_PREBUILT_OFFLINE=1` to skip the download and compile the native code locally instead (which takes longer). To always build from source, set `NN_PREBUILT=0`.

## Still stuck?

Ask in GitHub Discussions with the command you ran, the first error and a screenshot, removing any personal data first.

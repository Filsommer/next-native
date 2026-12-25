# Limitations

Most of your website runs natively in the app, while the features below don’t (everything still works on your website).

For many of them, move the component into its own file with `"use web"` at the top so only that part runs in a WebView:

```tsx
"use web"

export default function Preview() {
  return <iframe src="https://example.com" title="Preview" height={320} />
}
```

## Next.js

| Doesn’t work | Instead |
| --- | --- |
| Pages Router | Move routes to the App Router. |
| Service workers | Bundle static pages [inside the app](hosting.md#can-i-skip-the-server) and store data in IndexedDB. |
| Inline `<script>` on pages opened later | Import and call the code (`next/script` works for external scripts). |

## HTML

| Doesn’t work natively | Instead |
| --- | --- |
| `<iframe>` | Use a WebView, or link to the page. |
| `<canvas>` | Use a WebView. To resize photos, use the [Camera module](device-apis.md#take-a-photo). |
| `<math>` | Show formulas as SVG, or use a WebView. |
| `<embed>`, `<object>` | Use an image or video, or a WebView for documents. |
| `<map>` | Place links on top of the image. |
| `<template>`, `<slot>` | Use a WebView for custom elements. |
| `contentEditable` | Use a `<textarea>`, or a WebView for rich text editors. |

## Touch and layout

| Doesn’t work | Instead |
| --- | --- |
| Hover and right-click | Phones have neither, so add a visible button. |
| Tooltips on touchscreens | Add `data-native-overlay="callout"` to the tooltip. |
| HTML drag and drop | Use pointer events, or `drag` from Motion. |
| Selecting text across the page | Add a Copy button using `navigator.clipboard.writeText`. |
| Start and cancel events of CSS animations | [`onAnimationEnd` and `onTransitionEnd`](animations.md#do-something-when-an-animation-ends) work. |
| A button above a fixed element | The fixed element can catch its taps, so put both in one fixed container. |
| `window.print()` | Generate a PDF and share it. |

If a library’s color looks wrong in the app, define its CSS variable on `:root` as well as dark mode.

## Web features

| Doesn’t work natively | Instead |
| --- | --- |
| Web Workers | Use a WebView. |
| Built-in native maps | Web maps like Mapbox work in a WebView. For Apple or Google maps, add [native code](native-code.md). |
| Google sign-in popups | Use [system browser sign-in](sign-in.md). |
| Passkey suggestions on the keyboard | Show a [sign-in button](sign-in.md#use-a-passkey). |
| Google Analytics | Use a [supported tool](analytics.md). |
| Web session replay | Use the tool’s [iOS and Android SDKs](analytics.md#session-replay). |

Inside a WebView, React context can arrive after the first render, so pass anything needed right away as props.

## Operating systems

You can build Android apps on macOS, Windows and Linux.

| Doesn’t work | Instead |
| --- | --- |
| Building iPhone apps on Windows or Linux | Work on the app with Android, then build for iPhone on a Mac. |
| Project paths over about 140 characters on Windows | Use a short folder like `C:\dev\my-app`. |

We haven’t tested a phone over USB or `--aab` store bundles on Windows yet.

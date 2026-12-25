# How it works

next-native turns your Next.js app into a real iPhone and Android app from the same code. You keep writing pages, layouts and components as usual, and your website keeps working unchanged.

The difference is how screens render on a phone. Rather than running in a browser, each `<div>`, `<p>` or `<input>` becomes a native view: Apple’s own UI controls (UIKit) on iPhone and Android views on Android.

Take a normal Client Component:

```tsx
"use client"
import { useState } from "react"

export default function Page() {
  const [count, setCount] = useState(0)
  return (
    <button onClick={() => setCount(n => n + 1)}>
      Saved {count} times
    </button>
  )
}
```

On your website this is an HTML button, while in the app it becomes a native button that updates right on the phone.

## Where your code runs

- **Server Components and Server Actions** run in Next.js on your server, same as your website, so database code stays there.
- **Client Components** run on the phone, using JavaScriptCore on iPhone and Hermes on Android.
- **Scrolling, text selection and the keyboard** are the phone’s own.

## When something needs a browser

Some libraries rely on browser features phones lack, like drawing on a `<canvas>`. next-native puts only that component in a WebView (a small embedded browser inside the screen) while everything around it stays native.

Tap **NN → Highlight** while developing to outline WebViews in red. If one covers more than expected, see [Troubleshooting](troubleshooting.md#the-whole-screen-is-a-webview).

## Do I need a server?

It depends on your pages. Static pages can ship inside the app and open offline, while pages that read cookies or use Server Actions need a Next.js server, same as your website. [Hosting](hosting.md) explains both.

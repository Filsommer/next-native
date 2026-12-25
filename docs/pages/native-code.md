# Native code

Most apps never need this page. When you want a phone feature with no web API, or an existing iOS or Android SDK, you can add Swift and Kotlin without changing your website.

## Call native code

Native functions live in modules. From a Client Component, check that the module exists before calling it:

```tsx
"use client"
import { useState } from "react"
import { hasNative, callNative } from "@next-native/core/platform"

export default function Scan() {
  const [code, setCode] = useState("")
  async function scan() {
    if (!hasNative("Scanner")) return setCode("Type the code instead")
    try {
      setCode(String(await callNative("Scanner", "scan")))
    } catch {
      setCode("Scan failed")
    }
  }
  return <button onClick={scan}>{code || "Scan ticket"}</button>
}
```

`hasNative` returns `false` on your website and in older app versions, so always keep a fallback.

## Write the module

- **iPhone:** a Swift class in `native/ios/` conforming to `NNModule`
- **Android:** a Kotlin class in `native/android/` implementing `NNModule`

Match the module name, method names and return values on both platforms, and keep slow work off the main thread so the app doesn’t freeze.

Copy the Camera module in `node_modules/@next-native/core/modules/camera/` as an example, then restart `dev` to compile your code.

Native code can’t ship [over the air](updates.md), so users get it in the next store release.

## Replace a component with a native view

You can draw one component natively while keeping the React version for your website by placing native files beside it:

```text
Badge.tsx → website
Badge.ios.swift → iPhone
Badge.android.kt → Android
```

Use `NNSwiftUIComponent` for SwiftUI, `NNUIKitComponent` for UIKit and `NNViewComponent` for Android. Because the native view replaces the component and its children, pass everything as props and render it from a Server Component.

If you only need different React code in the app, add `Badge.native.tsx` instead (no Swift or Kotlin needed).

# Tablets and foldables

Responsive breakpoints like `md:` and `lg:` handle most layouts across screen sizes. When you also need the device type, such as showing a tip on a foldable, match the device directly.

With the [Tailwind import](styling.md#tailwind), these prefixes apply by device:

| Prefix | Applies to |
| --- | --- |
| `phone:` | Phones |
| `tablet:` | iPads and Android tablets |
| `foldable:` | Foldables, open or closed |
| `desktop:` | The app on a Mac |

Combine them with a platform prefix when needed (`ios:tablet:block` targets iPad), or match `[data-nn-device="tablet"]` on the root element in plain CSS.

None of these apply on your website, not even in a phone’s browser, so your page should still work without them.

## React to folding

Call `useDevice()` in a Client Component to update when someone folds or unfolds a device:

```tsx
"use client"
import { useDevice } from "@next-native/core/platform"

export default function Tip() {
  const { kind, posture } = useDevice()
  if (kind !== "foldable") return null
  return <p>{posture === "closed" ? "Unfold for more room" : "Try a wider view"}</p>
}
```

`posture` is `open`, `partially-open` or `closed`. Some devices don’t report it, so don’t hide anything essential behind it. On your website, `kind` is `web`.

## Rotation

Phones lock to portrait by default, while iPads always rotate. To let phones rotate too, add `"orientation": "any"` to `app/manifest.json` and rebuild the app.

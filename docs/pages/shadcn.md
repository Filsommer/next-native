# shadcn/ui

Your shadcn/ui components work in the app the same way they do on your website. Add them with the shadcn CLI and import them as usual:

```tsx
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export default function Trip() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Weekend in Porto</CardTitle>
      </CardHeader>
      <CardContent>
        <Button>View trip</Button>
      </CardContent>
    </Card>
  )
}
```

In the app they become native views with your styles and animations. Because you own the component files, you can tweak them for phones with [`native:`, `ios:` and `android:` classes](styling.md#tailwind) without touching your website.

We tested the UI SDK and Base UI versions of shadcn/ui on iPhone and Android.

## Text shows in a serif font

`shadcn init` can leave a new Next.js app without its Geist font, on the website too ([shadcn/ui #10391](https://github.com/shadcn-ui/ui/issues/10391)). Change this line in `app/globals.css`:

```css
--font-sans: var(--font-geist-sans);
```

## What runs in a WebView

Almost every component is native. A few need browser features phones don’t have, so those parts run in a [WebView](libraries.md) (an embedded browser inside the screen):

| Version | Components |
| --- | --- |
| Base UI | Combobox, Resizable |
| UI SDK | Carousel, Combobox, Command, Input OTP |

They look the same and your code doesn’t change, while the rest of the page stays native.

## Drawer or Sheet?

They look alike on the web, but behave differently in the app:

- **Drawer** becomes the phone’s bottom sheet, so people can drag it and swipe down to close. It always opens from the bottom, even if you pick another side.
- **Sheet** keeps your design and opens from the side you pick.

Use Drawer for a quick task at the bottom, and Sheet for a side menu or panel.

## Select or Native Select?

**Select** opens the list you designed on both your website and the app, and Dropdown Menu and Context Menu work the same way.

**Native Select** opens the phone’s own list instead, which suits long lists and simple forms.

## Make it feel native

A few small changes make shadcn/ui feel even more native:

- **Sheet and Sidebar to the screen edges.** Turn on [the whole screen](safe-areas.md), then add `pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]` to a side Sheet. For Drawer, put the bottom padding on the content inside it.
- **Tap feedback on buttons.** Add `data-native-haptic="light"` in `components/ui/button.tsx` (Switch already vibrates). See [Haptics](haptics.md).
- **The phone’s own switch or slider.** Add `className="native-look-platform"`. See [Native controls](native-controls.md).

## Good to know

- **Tooltip** opens on hover, so a tap won’t show it, same as in a phone’s browser. Use Popover for anything people need to read.
- **Toast** and **Sonner** messages appear above the tab bar on their own.

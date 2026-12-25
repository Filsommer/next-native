# Dialogs and sheets

Dialogs and popups from libraries like Radix and Base UI keep your own design in the app by default. When you want a native sheet instead (the panel that slides up from the bottom on phones), you can opt in on a popup or on an entire route.

## Show a dialog as a sheet

Add `data-native-overlay="sheet"` to the popup, as in this Base UI example:

```tsx
"use client"
import { Dialog } from "@base-ui/react/dialog"

export default function Filters() {
  return (
    <Dialog.Root>
      <Dialog.Trigger>Filters</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Popup data-native-overlay="sheet">
          <Dialog.Title>Filters</Dialog.Title>
          <Dialog.Close>Done</Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
```

Your website keeps showing your normal dialog, while in the app people can swipe the sheet down or press Back to dismiss it. If you control the open state yourself, wire up `onOpenChange` so your state stays in sync.

You can also use `"popover"` to point at the trigger button, or `"inline"` to keep your own layout after changing the app default. The attribute only works on real popup components, so a plain `<div>` styled like a popup stays unchanged.

To switch every dialog, drawer, popover and tooltip to the phone’s own style at once, set `"presentation": "system"` in `next-native.config.json`.

## Menus and selects

Dropdown menus, context menus and styled selects always keep your design on both phones, across UI SDK, Base UI, Radix and React Aria.

If you want the phone’s built-in menu instead, use a plain `<select>` (called **Native Select** in [shadcn/ui](shadcn.md#select-or-native-select)).

## Open a page as a sheet

A sheet can also be a full route with its own URL, which works well for flows like composing a message. Register the path in `next-native.config.json`:

```json
{ "routes": { "/compose": { "presentation": "formSheet" } } }
```

Now links to `/compose` open it as a sheet in the app (or a centered card on tablets) and as a normal page on your website. Because someone can still visit that URL directly, include a close or back button on the page.

# Native behavior and migration

Use CSS for appearance and motion. Choose behavior with JSX attributes, component props or
`next-native.config.json`. Browsers keep the ordinary markup. Leave `data-nn-*` to the runtime.

## Lists and refresh

Set defaults in `next-native.config.json`. This example leaves list selection automatic and asks for
system dialogs throughout the app.

```json
{
  "virtualList": "auto",
  "presentation": { "dialog": "system", "tooltip": "none" }
}
```

For one list, put **`data-native-virtual-list` directly on the element wrapping the `.map()`**.
Here the lower threshold applies to the orders alone. The refresh wrapper owns the page pull.

```tsx
import { PullToRefresh } from "@next-native/core/refresh"

type Order = { id: string, label: string }

export function Orders({ orders }: { orders: Order[] }) {
  return (
    <PullToRefresh tint="#2563eb">
      <h2>Recent orders</h2>
      <ul data-native-virtual-list="on">
        {orders.map(order => <li key={order.id}>{order.label}</li>)}
      </ul>
    </PullToRefresh>
  )
}
```

Both settings take `auto` (64 or more eligible rows), `on` (two or more) or `off` (build them all).
The attribute does not inherit. The first setting present wins, even when it says `auto`:
container attribute, explicit app config, legacy list or row CSS, then automatic selection.
Remove the attribute to follow config again. Use `off` if a library must query every row at startup.
A grid or sticky row can still prevent virtualization with `on`. Check the dev warning and
[Rows meter](debugging.md#performance-meters). See [long lists](writing-code.md#long-lists)
for forms, selectors and pagination.

Without a handler the pull refreshes the route. For client data, return the promise from
`onRefresh` so the spinner stays until it settles. Inside a Client Component, the same reload
function can serve a visible button for browsers, keyboards and assistive technology.

```tsx
import { PullToRefresh } from "@next-native/core/refresh"

function Refreshable({ reload, children }: { reload: () => Promise<void>, children: React.ReactNode }) {
  return (
    <PullToRefresh onRefresh={reload}>
      <button type="button" onClick={reload}>Refresh</button>
      {children}
    </PullToRefresh>
  )
}
```

Handle request errors in `reload`. Browsers render the wrapper as a div.
See [scroll box ownership](app-shell.md#pull-to-refresh).

## Popups and controls

Put the overlay choice on the popup itself. A trigger can also opt into tap feedback.

```tsx
"use client"

import { Dialog } from "@base-ui/react/dialog"

export function Filters() {
  return (
    <Dialog.Root>
      <Dialog.Trigger data-native-haptic="light">Filters</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop />
        <Dialog.Popup data-native-overlay="sheet">
          <Dialog.Title>Filters</Dialog.Title>
          <label>
            From
            <input type="date" data-native-control="platform" data-native-picker-style="wheels" />
          </label>
          <Dialog.Close>Done</Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
```

* **Popup.** A specific choice overrides the app's `presentation`. Use `system` to let the host
  choose, `sheet`, `popover` or `modal` for a surface,
  `callout` for tooltips, `inline` to keep markup or `auto` for the default policy.
  `none` requests dismissal and releases focus containment, accessibility modality and Back.
  Update controlled state on close. A popup does not add a history entry.
  For a page use [route presentation and detents](presentation.md#routes).
* **Widget.** `data-native-control="platform"` selects system controls for supported dates, times,
  and plain single selects. Set `"web"` to restore web behavior in a subtree.
  Styled menus and selects keep their markup. For the phone’s menu, use Native Select (`<select>`).
  Both control and picker options inherit. Choose `compact` (default), `inline` or `wheels`.
  On iOS the platform picker commits as it changes, the web-style picker on dismissal.
  Android uses dialogs and the spinner waits for OK. Check validation before autosaving.
* **Feedback.** `data-native-haptic` inherits. Choose `light`, `medium`, `heavy`, `soft`, `rigid`,
  `selection`, `success`, `warning` or `error`. Use `none` to mute and `auto` to restore defaults.
  For success after a save, call [haptics](app-shell.md#haptics) when the save completes.

## Tabs and navigation

In a tabs layout, choose the bar separately from its navigation history. The wrapper around
`children` controls page gestures. Here the title travels with an iOS screen push.

```tsx
import { TabBar } from "@next-native/core/tab-bar"

export default function LibraryLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <main data-native-push="screen" data-native-back-swipe="auto">
        <h1>Library</h1>
        {children}
      </main>
      <TabBar.Root look="system" minimize="on-scroll-down">
        <TabBar.Tab href="/" symbol="books.vertical">Books</TabBar.Tab>
        <TabBar.Tab href="/saved" symbol="bookmark">Saved</TabBar.Tab>
      </TabBar.Root>
    </>
  )
}
```

* `look="web"` (default) keeps the authored bar. `system` requests UIKit or an eligible Android rail.
  `sidebar` requests the iPad sidebar and keeps authored markup on Android. Style the browser bar too.
  For a system bar choose `minimize="never"` (default), `automatic`, `on-scroll-down` or
  `on-scroll-up`. See [the app shell](app-shell.md) for sizing, OS versions and persistent sheets.
* `data-native-back-swipe="auto"` follows the layout. Whole pages normally slide back and inner
  pages swap in place. Use `on` or `off` for an explicit iOS swipe and Android Back preview policy.
  Android system Back still works with preview off. Offer a visible link for direct entry.
* `data-native-push="screen"` asks iOS to include the layout in a whole-screen push.
  The outgoing screen can be a snapshot. Avoid live fields, playing media and sticky bars there.
  Android ignores this option.

## Migrating from native CSS

Upgrade the native binaries before relying on new options. Legacy behavior works as a fallback
for one minor release. Development builds warn and name the replacement. Check shared classes
and platform variants as well as inline styles. Move conditional behavior into the component.

| Old behavior | Replacement |
|---|---|
| `--native-presentation`, e.g. `native-sheet` | `data-native-overlay="sheet"` on the popup or `presentation` in config |
| `--native-virtual-list` on a list or its rows | `virtualList` in config or `data-native-virtual-list` on the list container |
| `--native-refresh`, `native-refresh` | Wrap the content with `PullToRefresh`. Keep `--native-refresh-tint` for color. |
| `--native-haptic`, e.g. `native-haptic` | `data-native-haptic="light"` on the control or group |
| `--native-tabbar` and `--native-tabbar-minimize` | `look` and `minimize` on `TabBar.Root` |
| `--native-look` on widgets and `--native-picker-style` | Set `data-native-control` and `data-native-picker-style`. Keep `--native-look` for switch and slider paint. |
| Swipe inferred from `--native-segment-transition` | Keep CSS for animation. Set `data-native-back-swipe="auto"` for layout defaults. To preserve an explicit slide's gesture use `on`, or `off` for fade or none. |
| `data-nn-push="screen"` | `data-native-push="screen"` on the layout. Link attributes `data-native-presentation` and `data-native-detents` stay unchanged. |

During migration, omitting the control or swipe option can still select behavior from CSS.
Set both explicitly where those styles apply. Remove obsolete classes and retest Back, dismissal,
picker events and refresh in development. See [all utility spellings and retained CSS](styling.md).

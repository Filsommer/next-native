# Tab bar

A tab bar sits at the bottom of the screen so people can switch between the main sections of your app. Group those pages in one Next.js folder and render `TabBar` in its layout:

```text
app/(tabs)/
  layout.tsx → tab bar
  page.tsx → Home
  notes/page.tsx → Notes
```

```tsx
// app/(tabs)/layout.tsx
import { TabBar } from "@next-native/core/tab-bar"

export default function Tabs({ children }: { children: React.ReactNode }) {
  return (
    <>
      <main className="pb-24">{children}</main>
      <TabBar.Root look="system"
        className="fixed inset-x-0 bottom-0 flex justify-around bg-white p-4 text-black">
        <TabBar.Tab href="/" symbol="house">Home</TabBar.Tab>
        <TabBar.Tab href="/notes" symbol="note.text">Notes</TabBar.Tab>
      </TabBar.Root>
    </>
  )
}
```

Each tab keeps its own place. If you open a note, switch to Home and come back, that note is still open.

## Keep your website as it is

`TabBar` also works on your website, where it’s a normal `<nav>` with links that you style yourself. If your website already has a menu, you probably don’t want both. These classes show the bar only in the app and the menu only on the website:

```tsx
<nav className="native:hidden">…your website’s menu…</nav>
<main className="native:pb-24">{children}</main>
<TabBar.Root look="system"
  className="hidden native:flex fixed inset-x-0 bottom-0 justify-around bg-white p-4 text-black">
```

Your website then looks exactly as it did before. The `native:` classes come with the [Tailwind import](styling.md#tailwind).

## Choose the look

`look="system"` shows Apple’s own tab bar on iPhone, while Android and your website use your `className`. On larger Android screens, the tabs move to the side. Leave `look` out to use your own design on iPhone too.

## Add icons

Apple’s bar reads `symbol` from [SF Symbols](https://developer.apple.com/sf-symbols/) (Apple’s icon set). Pass any icon component as `icon` for your own bar:

```tsx
<TabBar.Tab href="/notes" symbol="note.text" icon={<NotebookIcon />}>Notes</TabBar.Tab>
```

Without `symbol`, Apple’s bar uses the SVG from `icon`.

## Show a badge

Use `badge` for a count or short text, like unread messages:

```tsx
<TabBar.Tab href="/inbox" symbol="tray" badge={3}>Inbox</TabBar.Tab>
```

## Hide the bar on some pages

A page shows the bar because it shares the layout that renders `TabBar`, not because of the `(tabs)` folder name. Pages like `app/sign-in/page.tsx` do not share that layout, so they open full screen over the bar. Once someone goes back, the bar appears again. The same layouts apply on your website, where those pages have no bar either.

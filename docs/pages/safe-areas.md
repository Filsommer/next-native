# Safe areas

Safe areas are the parts of a phone screen not covered by the clock at the top or the home bar at the bottom. By default your page stays inside them so nothing gets hidden.

To let a photo, color or header reach the screen edges, turn on `cover` in your root layout:

```tsx
export const viewport = { viewportFit: "cover" }
```

Now your page sits behind the clock and battery icons, so add the top safe area as padding to keep text clear while the background fills the top:

```tsx
export default function Header() {
  return (
    <header className="bg-white pt-[env(safe-area-inset-top)] text-black">
      <h1 className="p-4 text-xl font-bold">Notes</h1>
    </header>
  )
}
```

Use `safe-area-inset-bottom` the same way for bottom bars, plus `safe-area-inset-left` and `safe-area-inset-right` if your app rotates. Because this is standard CSS, it also works on your website in a phone’s browser.

## Change the color behind the clock

If you keep the default instead of `cover`, set `themeColor` to paint the strip behind the clock for light and dark mode:

```tsx
export const viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
}
```

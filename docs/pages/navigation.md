# Navigation

Navigation works like any Next.js app. Folders in `app/` are routes, and you link between them with `next/link`:

```tsx
import Link from "next/link"

export default function Notes() {
  return <Link href="/notes/1">Shopping list</Link>
}
```

On your website that link opens a page as usual, while in the app it slides in as a new screen so people can swipe or press Back to return. Whether it takes over the whole screen depends on [your layouts](#your-layouts-shape-the-app).

## Your layouts shape the app

Because layouts decide what stays visible across routes, they also decide how native the app feels:

- **A layout that only wraps `children`** lets each page push in full screen, with the back swipe people expect.
- **A layout with a shared header or footer** keeps those bars in place and swaps only the middle, like a website.

If your website puts a header in `app/layout.tsx`, every app screen gets it too. That works, but it can feel like a website. Keep only providers and styles in the root layout, give your website pages their own layout, and put app pages in a group with a tab bar:

```text
app/
  layout.tsx → providers and styles for every page
  (marketing)/
    layout.tsx → website header and footer
    page.tsx → /
    pricing/page.tsx → /pricing
  (tabs)/
    layout.tsx → tab bar
    inbox/page.tsx → /inbox
  sign-in/page.tsx → /sign-in, with neither
```

Folder names in parentheses stay out of the URL, so your website links don’t change. Next, see [how to add the tab bar](tab-bar.md).

## Choose the first screen

Once those groups are separate, the app still opens on `/` by default, which is often a marketing page. To start on another route instead, add `next-native.config.json` next to `package.json`:

```json
{
  "initialRoute": "/inbox"
}
```

Restart `dev` after changing it. Other options are in [Configuration](config.md).

## Navigate from code

When a button or form save should open a page, use `useRouter`:

```tsx
"use client"
import { useRouter } from "next/navigation"

export default function Done() {
  const router = useRouter()
  return <button onClick={() => router.push("/notes")}>Done</button>
}
```

Use `router.push` to add a screen, `router.back` to go back, or `router.replace` to swap the current screen so Back skips it (useful after sign-in).

Someone arriving from a notification has no previous screen, so give detail pages a visible link back to their list.

## Open website links in the app

Links to your website can open your app instead of the browser (universal links on Apple, App Links on Android).

1. Add your domain in `next-native.config.json`, using `paths` to limit which routes open the app:

```json
{ "links": { "domains": ["example.com"], "paths": ["/notes/*"] } }
```

2. Prove domain ownership by serving `/.well-known/apple-app-site-association` for Apple and `/.well-known/assetlinks.json` for Android (with the signing certificate fingerprint of the installed app).
3. Rebuild the app, close it, and tap a link in a message.

## Suggest your app in Safari

Safari can show a small banner at the top of your website that offers your iPhone app. Next.js has this built in, so you only add your App Store ID to the root layout:

```tsx
// app/layout.tsx
export const metadata = {
  itunes: { appId: "123456789" },
}
```

People without the app see a button to the App Store, and people who have it can open it from the same place. The banner only appears in Safari on iPhone and iPad, once your app is in the App Store. Your app ignores this setting.

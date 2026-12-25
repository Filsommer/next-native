# Styling

Your existing CSS works in the app too. next-native reads your global CSS, CSS Modules, Tailwind classes and inline styles, and applies them to native views while your website stays unchanged.

## Tailwind

With Tailwind 4, add one import to your global stylesheet for classes that apply only in the app:

```css
@import "tailwindcss";
@import "@next-native/core/tailwind.css";
```

| Prefix | Applies to |
| --- | --- |
| `native:` | The app on both platforms |
| `ios:` | The iPhone and iPad app |
| `android:` | The Android app |

For example, `p-4 native:p-6` uses more padding in the app while leaving your website at `p-4`. There are also prefixes for [tablets and foldables](devices.md).

## Liquid Glass

Add `native-glass` to a header, card or button for Apple’s Liquid Glass effect on iOS 26 and later:

```tsx
<header className="bg-white/90 text-black native-glass">
```

Everywhere else, and when Reduce Transparency is on, your normal background shows, so keep it readable on its own.

## If a style is missing

- Check that your root layout imports the stylesheet.
- Write full Tailwind class names, because Tailwind can’t scan names built in code like `"p-" + size`.
- Tap **NN → Inspect** in the app to see which styles an element received.
- Run `npx next-native check` to find CSS with no effect in the app.

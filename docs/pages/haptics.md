# Haptics

Haptics are the small vibrations you feel when you tap something on a phone. Switches vibrate on their own, and you can add the same feel to a button with one attribute:

```tsx
<button data-native-haptic="light">Save</button>
```

Browsers ignore this attribute, so your website doesn’t change. In the app it fires on tap unless someone turned haptics off in their phone’s settings.

## Choose a vibration

| Value | Use it for |
| --- | --- |
| `light`, `medium`, `heavy` | A tap, from subtle to strong |
| `soft`, `rigid` | A tap that feels softer or harder |
| `selection` | Moving through a list of choices |
| `success`, `warning`, `error` | The result of an action |

If a control vibrates by default, like a switch, set `data-native-haptic="none"` to turn it off.

## Add it to every button

Put the attribute in your button component (with shadcn/ui, `components/ui/button.tsx`) instead of repeating it. It also inherits, so you can set it on a wrapper around several buttons.

## Run it from code

An attribute fires on tap, so when feedback should wait until work finishes, call it from code instead:

```tsx
import { success } from "@next-native/core/haptics"

await save()
success()
```

The module also exports `impact`, `selection`, `warning` and `error`. On your website they vibrate in browsers that support it and do nothing elsewhere.

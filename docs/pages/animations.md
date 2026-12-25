# Animations

CSS transitions, CSS animations and [Motion](https://motion.dev) run natively in the app, so the animations on your website usually carry over unchanged.

For simple state changes, a CSS transition is enough:

```css
.notice {
  transition: opacity 180ms ease, transform 180ms ease;
}
.notice[data-read="true"] {
  opacity: 0.65;
  transform: translateX(4px);
}
@media (prefers-reduced-motion: reduce) {
  .notice { transition: none; }
}
```

```tsx
"use client"
import { useState } from "react"

export default function Notice() {
  const [read, setRead] = useState(false)
  return (
    <button className="notice" data-read={String(read)}
      aria-pressed={read} onClick={() => setRead(!read)}>
      {read ? "Read" : "New message"}
    </button>
  )
}
```

Animating `opacity` and `transform` stays smoothest because nothing else shifts, and the media query turns motion off for people who prefer reduced motion.

## Dragging and reordering

Use Motion when something follows a finger or list items swap places. For a sortable list, use `Reorder.Group` and start drags from a handle so the rest of the row still scrolls the page.

## If an animation stutters

Development builds run slower, so test a release build on a real phone first:

```sh
npx next-native run ios --device --release
```

If it still stutters, remove blur effects and render fewer items on screen, since those are the usual causes.

## Do something when an animation ends

`onAnimationEnd` and `onTransitionEnd` work in the app like they do on your website. Most people use them to remove a message after it fades out:

```css
.closing { animation: fade-out 200ms forwards; }
@keyframes fade-out { to { opacity: 0; } }
```

```tsx
"use client"
import { useState } from "react"

export default function Saved() {
  const [state, setState] = useState("open")
  if (state === "gone") return null
  return (
    <div className={state} onAnimationEnd={() => setState("gone")}>
      Saved <button onClick={() => setState("closing")}>Close</button>
    </div>
  )
}
```

If you turn animations off for reduced motion, set the duration to `0s` rather than using `animation: none`. A `0s` animation still sends the event, so the message goes away.

Two things differ from a browser:

- When one element moves and scales with different durations, both events arrive once the longer one is done.
- In long lists, rows that are off screen don’t send events, so keep their state in the parent component.

# Reorder: drag to reorder lists, strips and grids

Use **Motion's `Reorder`** (`motion/react`) with a **long-press lift** (or a grip) for every drag-to-reorder UI: a
list, a strip, a grid, a grip handle, server-rendered rows with a client `Reorder` keeping their order. The same
component is the website's; next-native plays the drag on the UI thread of iOS and Android: the item follows the
finger, draws over its neighbours, the others slide with Motion's layout animation, and the scroller auto-scrolls near
its edges with the item kept under the finger. `@dnd-kit/*`, `react-dnd` and `@hello-pangea/dnd` run as web islands
today (a WebView): they work but feel less smooth (the touch is shared between the WebView and the page) and have no
native lift. Existing dnd-kit code in a scrolling page: `MouseSensor` + `TouchSensor` with a delay, not `PointerSensor`
(the browser cancels a panning touch pointer). Full guide with the reasons: `docs/guides/reorder.md` in a checkout.

| Layout | `Reorder.Group` | Scroller |
|---|---|---|
| long list | `axis="y"` | the page (nothing to add) or an `overflow-y-auto` `motion.div layoutScroll` around the group |
| horizontal strip | `axis="x"`, `className="flex w-max gap-3"` | `<motion.div layoutScroll className="overflow-x-auto">` around the group |
| grid | `axis="xy"` (Motion 15) on a `grid grid-cols-3` | the page |

## The lift hook

```tsx
"use client";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DragControls } from "motion/react";

export function useLongPressLift<T extends HTMLElement>(controls: DragControls, delay = 300) {
  const ref = useRef<T>(null);
  const [lifted, setLifted] = useState(false);
  const held = useRef(false);
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => { // once lifted, the page must not scroll under the drag (React's onTouchMove is passive)
    const el = ref.current;
    if (!el) return;
    const keep = (e: TouchEvent) => { if (held.current && e.cancelable) e.preventDefault(); };
    el.addEventListener("touchmove", keep, { passive: false });
    return () => el.removeEventListener("touchmove", keep);
  }, []);
  const cancel = () => { if (press.current) clearTimeout(press.current.timer); press.current = null; };
  const lift = (e: ReactPointerEvent) => { cancel(); held.current = true; setLifted(true); navigator.vibrate?.(10); controls.start(e); };
  const drop = () => { cancel(); if (!held.current) return; held.current = false; setLifted(false); navigator.vibrate?.(5); };
  return {
    ref, lifted, lift, drop,
    pressProps: {
      onPointerDown(e: ReactPointerEvent<T>) {
        if (e.button !== 0) return;
        cancel();
        press.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => lift(e), delay) };
      },
      onPointerMove(e: ReactPointerEvent<T>) {
        const p = press.current;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) cancel(); // a scroll, not a press
      },
      onPointerUp: drop,
      onPointerCancel: drop,
    },
  };
}
export const LIFTED = { scale: 1.04, boxShadow: "0 12px 28px rgba(0,0,0,0.22)" };
export const RESTING = { scale: 1, boxShadow: "0 0 0 rgba(0,0,0,0)" };
```

In the same file, add an item.

```tsx
import { memo } from "react";
import { Reorder, useDragControls } from "motion/react";

type Row = { id: string };
const Row = memo(function Row({ row }: { row: Row }) { // memo: a re-order renders the group, not every row
  const controls = useDragControls();
  const lp = useLongPressLift<HTMLLIElement>(controls);
  return (
    <Reorder.Item as="li" value={row} ref={lp.ref} dragListener={false} dragControls={controls} onDragEnd={lp.drop}
      animate={lp.lifted ? LIFTED : RESTING} className="relative select-none bg-background" style={{ WebkitTouchCallout: "none" }}
      {...lp.pressProps}>
      …
    </Reorder.Item>
  );
});
```

## Rules

- `dragListener={false}` + a lift (long-press or a grip with `touch-action: none` whose `onPointerDown` calls
  `e.stopPropagation(); lp.lift(e)`). An item dragged by its own touches takes every touch on its axis: the list
  cannot scroll.
- `relative` on block-list items (Motion's `z-index: 1` on the dragged item needs a positioned box), a background so
  the lifted item hides what it passes, `select-none` + `-webkit-touch-callout: none`.
- A scroller around the group is a `motion.div` with `layoutScroll` (else each re-order during auto-scroll reads the
  scroll as the items moving: on the web too).
- Stable `values` (objects or ids) and keys, and `memo` on the item component: each re-order is a render, and
  without `memo` a long list re-renders every row's content on each one (natively: dropped frames while it
  auto-scrolls). The `Reorder.Item`s do not re-render (on the web Motion re-renders them to measure them for the slide; next-native's group sends one layout tick and native measures them).
- `navigator.vibrate(ms)` is the haptic: a light impact natively and on Chrome for Android; Safari has none.
- Server-rendered rows may come in as `children`: a client wrapper can keep the order of `Children.toArray(children)`
  (each child's index as its value); next-native gives a client component one slot per React child, as React DOM.
- Animation options, Motion's own props on `Reorder.Item` (web and native alike): the others **swap instantly** with
  `transition={{ layout: { duration: 0 } }}` (default: they slide). The drop: Motion's default spring (bounceStiffness
  200 / bounceDamping 40) leaves a ~0.5 s tail and the lift's scale overshoots; **recommended: a quick settle**,
  `dragTransition={{ bounceStiffness: 1000, bounceDamping: 64 }}` (~0.15 s, no overshoot) and
  `transition={{ layout: { duration: 0.45, ease: [0.4, 0, 0.1, 1] }, scale: { duration: 0.15, ease: "easeOut" },
  boxShadow: { duration: 0.15, ease: "easeOut" } }}` (name `layout`: `transition` is also the layout's); at once:
  `dragTransition={{ bounceStiffness: 1e6, bounceDamping: 1e7 }}`. Not `layout={false}`: the dragged item then leaves
  the finger when its slot changes.

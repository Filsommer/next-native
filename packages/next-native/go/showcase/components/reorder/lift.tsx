"use client";
import { createContext, useContext, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DragControls } from "motion/react";

// The recommended way to lift a Reorder.Item (docs/guides/reorder.md in next-native): press and hold, as iOS and Android
// lists do. A move before the hold ends is a scroll; after it the item is dragged (useDragControls) and the page stays
// still: a touchmove listener that may cancel it (passive: false) keeps the touch from the browser's scroll, and
// next-native waits for that listener the same way. A light haptic on the lift (navigator.vibrate: Android's Chrome
// and next-native on both platforms; Safari has none).
export const LIFT_DELAY = 300;

export function useLongPressLift<T extends HTMLElement>(controls: DragControls, delay = LIFT_DELAY) {
  const ref = useRef<T>(null);
  const [lifted, setLifted] = useState(false);
  const held = useRef(false);
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const keep = (e: TouchEvent) => { if (held.current && e.cancelable) e.preventDefault(); };
    el.addEventListener("touchmove", keep, { passive: false });
    return () => el.removeEventListener("touchmove", keep);
  }, []);
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const lift = (e: ReactPointerEvent) => {
    cancel();
    held.current = true;
    setLifted(true);
    navigator.vibrate?.(10);
    controls.start(e);
  };
  const drop = () => {
    cancel();
    if (!held.current) return;
    held.current = false;
    setLifted(false);
    navigator.vibrate?.(5);
  };
  return {
    ref,
    lifted,
    lift,
    drop,
    /** On the item: the press that lifts it. */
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

// What a lifted item looks like (iOS and Android lift it with a shadow and a slight scale).
export const LIFTED = { scale: 1.04, boxShadow: "0 12px 28px rgba(0,0,0,0.22)" };
export const RESTING = { scale: 1, boxShadow: "0 0 0 rgba(0,0,0,0)" };

// How the other items move when the dragged one passes them, and how it lands, with Motion's own props
// (docs/guides/reorder.md in next-native, "Animation options"); the same props work in Safari and Chrome:
// * slide (the default): Reorder.Item's layout animation. Instant swap: `transition={{ layout: { duration: 0 } }}`.
// * spring into place on drop (the default: dragSnapToOrigin's spring, Motion's bounceStiffness 200 / bounceDamping 40).
//   None: `dragTransition={{ bounceStiffness: 1e6, bounceDamping: 1e7 }}` (what Motion uses when dragElastic is 0).
export type ReorderMotion = { slide: boolean; spring: boolean };
const NO_LAYOUT_ANIMATION = { layout: { duration: 0 } };
const NO_DROP_SPRING = { bounceStiffness: 1e6, bounceDamping: 1e7 };

export const ReorderMotionContext = createContext<ReorderMotion>({ slide: true, spring: true });

/** The Reorder.Item props for the chosen options (spread them on the item). */
export function useReorderMotion() {
  const { slide, spring } = useContext(ReorderMotionContext);
  return { ...(!slide && { transition: NO_LAYOUT_ANIMATION }), ...(!spring && { dragTransition: NO_DROP_SPRING }) };
}

/** The demo's two checkboxes above a list; its items read the options from ReorderMotionContext. */
export function ReorderMotionToggles({ value, onChange }: { value: ReorderMotion; onChange: (v: ReorderMotion) => void }) {
  return (
    <div className="flex flex-col gap-2.5 px-4 pb-3 text-[15px]">
      <label className="flex items-center gap-2">
        <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={value.slide} onChange={(e) => onChange({ ...value, slide: e.target.checked })} />
        Animate items moving out of the way
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={value.spring} onChange={(e) => onChange({ ...value, spring: e.target.checked })} />
        Spring into place on drop
      </label>
    </div>
  );
}

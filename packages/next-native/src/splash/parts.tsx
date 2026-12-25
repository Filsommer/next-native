'use client';
// `@next-native/core/splash` on the web. Natively the root layout's Splash.Root is drawn over the first
// frame and lifted above everything (ios/Runtime/App/NNSplash.swift, android …/app/NNSplash.kt); on the web it renders
// nothing unless `web` asks for it: then it is server-rendered (in the first paint), leaves after its animations
// (`until="done"`: after Splash.done(), `timeout` at most) with its exit, and with `web="once"` an inline script hides
// it before the first paint when this visit showed it already.
import { useEffect, useRef, useState } from 'react';
import type { SplashRootProps } from './types';

const SEEN = 'nn-splash-seen';
const DONE = 'nn-splash-done';

export function Root({ until = 'animation', exit = 'fade', timeout = 3000, web = false, className, style, children }: SplashRootProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.hidden) return setGone(true);
    if (web === 'once') try { sessionStorage.setItem(SEEN, '1'); } catch {} // storage off, or full: shown again next time
    let over = false;
    const leave = () => {
      if (over) return;
      over = true;
      const frames = exit === 'zoom' ? [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.6)' }] : [{ opacity: 1 }, { opacity: 0 }];
      if (exit === 'none') return setGone(true);
      el.animate(frames, { duration: exit === 'zoom' ? 400 : 300, easing: 'ease-in', fill: 'forwards' }).finished.then(() => setGone(true), () => setGone(true));
    };
    const timer = setTimeout(leave, until === 'animation' ? 10_000 : timeout);
    if (until === 'animation') Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)).then(leave, leave);
    else if (until === 'content') leave(); // hydrated: the page is here
    window.addEventListener(DONE, leave);
    return () => { clearTimeout(timer); window.removeEventListener(DONE, leave); };
  }, [until, exit, timeout, web]);
  if (!web || gone) return null;
  return (
    <div ref={ref} className={className} style={style} data-nn-splash="">
      {web === 'once' && <script dangerouslySetInnerHTML={{ __html: `try{sessionStorage.getItem('${SEEN}')&&(document.currentScript.parentNode.hidden=true)}catch(e){}` }} />}
      {children}
    </div>
  );
}

/** Ends a `<Splash.Root until="done">` (call it from a client component once it is ready). */
export function done(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DONE));
}

"use client";
import { useEffect, useRef } from "react";
import lottie from "lottie-web";

// scripts/app-entry-check.sh: an animation (lottie-web: the native player fetches `path`) and a sound (<audio>: the
// native media player fetches `src`), both from the app's server
export function MediaProbe() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const a = lottie.loadAnimation({ container: box.current, renderer: "svg", loop: false, autoplay: true, path: "/api/anim" });
    return () => a.destroy();
  }, []);
  return (
    <div>
      <div ref={box} style={{ width: 24, height: 24 }} />
      <audio src="/api/tone" preload="auto" muted />
    </div>
  );
}

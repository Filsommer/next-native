"use client";
import { useEffect } from "react";

// The documented per-page lock (docs/REFERENCE.md "Orientation"): locked while mounted, unlocked by its cleanup.
// `globalThis.__soSettled` records how its lock() settled (jsc/screen-orientation.js).
// (TypeScript's DOM types dropped lock(): every browser but Safari has it)
type Lockable = ScreenOrientation & { lock(type: string): Promise<void> };

export default function Orientation({ name, type = "landscape" }: { name: string; type?: string }) {
  useEffect(() => {
    const settled = ((globalThis as { __soSettled?: string[] }).__soSettled ??= []);
    (screen.orientation as Lockable).lock(type).then(() => settled.push(name + " ok"), (e: Error) => settled.push(name + " " + e.name));
    return () => screen.orientation.unlock();
  }, [name, type]);
  return <span>{name}</span>;
}

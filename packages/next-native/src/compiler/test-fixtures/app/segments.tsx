"use client";
import { useParams, usePathname, useRouter, useSelectedLayoutSegment, useSelectedLayoutSegments } from "next/navigation";

export default function Segments() {
  const router = useRouter();
  return (
    <p>
      {usePathname()} {JSON.stringify(useParams())} {String(useSelectedLayoutSegment())} {JSON.stringify(useSelectedLayoutSegments())}
      <button onClick={() => router.replace("/replaced")}>replace</button>
    </p>
  );
}

/** What the segment hooks return for a parallel slot other than `children` (native's "slotSegments" op). */
export function SlotSegments({ slot }: { slot: string }) {
  return <p>{String(useSelectedLayoutSegment(slot))} {JSON.stringify(useSelectedLayoutSegments(slot))}</p>;
}

/** An error.tsx component: `error` and `retry` as the native error boundary passes them. */
// antigravity-security M15: what revive made of a function marker and an own "__proto__" key (fixtures.js)
export function PropsProbe({ retry, p }: { retry: unknown; p: Record<string, unknown> }) {
  return <p>{typeof retry} {String(p.polluted)} {String(Object.hasOwn(p, "__proto__"))}</p>;
}

export function ErrorView({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <p>
      {error instanceof Error ? "Error" : "not an Error"} {error.message} {error.digest}
      <button onClick={() => retry()}>retry</button>
    </p>
  );
}

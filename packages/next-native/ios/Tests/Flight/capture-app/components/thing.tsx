"use client";
import { useState } from "react";

type Props = {
  label?: string; initial?: number; tags?: string[]; meta?: unknown; since?: Date; children?: React.ReactNode;
  m?: Map<string, number>; s?: Set<string>; big?: bigint | number; inf?: number; neg?: number; nan?: number; undef?: unknown;
  dollar?: string; action?: (data: FormData) => void;
};

/** A client component that receives every Flight value type as props. */
export default function Thing({ label = "Thing", initial = 0, children, since, m, s, big }: Props) {
  const [count, setCount] = useState(initial);
  return (
    <div className="card">
      <button onClick={() => setCount(count + 1)}>{label}: {count}</button>
      {since ? <p>since {since.toISOString()}</p> : null}
      {m ? <p>map {m.size}</p> : null}
      {s ? <p>set {s.size}</p> : null}
      {typeof big === "bigint" ? <p>big {big.toString()}</p> : null}
      {children}
    </div>
  );
}

export function NamedThing({ text }: { text: string }) {
  return <span className="card">{text}</span>;
}

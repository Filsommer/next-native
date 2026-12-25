"use client";
import { useEffect, useState } from "react";

export default function Ticker({ every = 5, stopAt = 3 }: { every?: number; stopAt?: number }) {
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    if (ticks >= stopAt) return;
    const id = setTimeout(() => setTicks((t) => t + 1), every);
    return () => clearTimeout(id);
  }, [ticks, every, stopAt]);
  return <span>ticks={ticks}</span>;
}

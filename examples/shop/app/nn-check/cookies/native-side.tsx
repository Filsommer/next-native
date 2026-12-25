"use client";
import { useEffect, useState } from "react";

const get = (name: string) => document.cookie.split("; ").find((c) => c.startsWith(name + "="))?.slice(name.length + 1);

export function NativeSide() {
  const [state, setState] = useState("pending");
  useEffect(() => {
    const token = Math.random().toString(36).slice(2, 10);
    document.cookie = `nnck_n=${token}; path=/`;
    console.warn("next-native check: cookies pending");
    const t0 = Date.now();
    const t = setInterval(() => {
      if (get("nnck_w") === token && get("nnck_n2") !== token) document.cookie = `nnck_n2=${token}; path=/`;
      if (get("nnck_done") === token) {
        clearInterval(t);
        setState("ok");
        console.warn("next-native check: cookies ok");
      } else if (Date.now() - t0 > 45_000) {
        clearInterval(t);
        setState("failed");
        console.error(`next-native check: cookies failed: token ${token}, the store has ${document.cookie.split("; ").filter((c) => c.startsWith("nnck_")).join(", ") || "none of them"}`);
      }
    }, 200);
    return () => clearInterval(t);
  }, []);
  return <p className="text-sm">Native island: {state}</p>;
}

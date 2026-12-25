"use client";
"use web";
import { useEffect, useState } from "react";

const get = (name: string) => document.cookie.split("; ").find((c) => c.startsWith(name + "="))?.slice(name.length + 1);

// the web island (its page's document.cookie: the app's store, kept current by native)
export function WebSide() {
  const [state, setState] = useState("waiting");
  useEffect(() => {
    const t = setInterval(() => {
      const token = get("nnck_n");
      if (!token) return;
      if (get("nnck_w") !== token) { document.cookie = `nnck_w=${token}; path=/`; setState("echoed"); }
      if (get("nnck_n2") === token && get("nnck_done") !== token) { document.cookie = `nnck_done=${token}; path=/`; setState("done"); }
    }, 200);
    return () => clearInterval(t);
  }, []);
  return <p className="text-sm">Web island: {state}</p>;
}

"use client";
"use web";
import { useEffect, useState } from "react";

// A web island's request to the app's server (it goes through the app's network stack: the same header)
export function WebPing() {
  const [seen, setSeen] = useState("…");
  useEffect(() => {
    fetch("/api/whoami?from=web-island").then((r) => r.json()).then((j) => setSeen(j.platform)).catch((e) => setSeen(String(e)));
  }, []);
  return <p>web island: server saw {seen}</p>;
}

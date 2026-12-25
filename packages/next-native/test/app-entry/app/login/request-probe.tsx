"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { whoCalls } from "../actions";
import { WebPing } from "./web-ping";
import { MediaProbe } from "./media-probe";

// scripts/app-entry-check.sh: one request of every kind from the app, once per launch; the check's logging proxy reads
// each one's X-Next-Native and User-Agent. A route handler (fetch), a Server Action, a prefetch, a WebSocket, a picture,
// a web island's fetch, an animation and a sound (MediaProbe), then a navigation to / (the proxy sends the app to /login) and one to /upgrade.
let ran = false;

export function RequestProbe() {
  const router = useRouter();
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    if (ran) return;
    ran = true;
    const note = (s: string) => setLog((l) => [...l, s]);
    (async () => {
      const r = await fetch("/api/whoami").then((x) => x.json()).catch((e) => ({ error: String(e) }));
      note(`fetch ${JSON.stringify(r)}`);
      note(`action ${await whoCalls().catch((e) => String(e))}`);
      router.prefetch("/upgrade");
      await new Promise<void>((done) => {
        const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws");
        const end = () => { note("ws"); done(); };
        ws.onopen = () => { ws.close(); end(); };
        ws.onerror = end;
        setTimeout(end, 5000);
      });
      await new Promise((r) => setTimeout(r, 1500)); // the picture, the web island's fetch, the animation and the sound
      router.push("/");
      await new Promise((r) => setTimeout(r, 3000));
      router.push("/upgrade");
    })();
  }, [router]);
  return (
    <section>
      <img src="/api/avatar" width={24} height={24} alt="" />
      <WebPing />
      <MediaProbe />
      {log.map((l) => <p key={l}>{l}</p>)}
    </section>
  );
}

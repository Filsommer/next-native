import "server-only";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

// Rate and concurrency limits of the chat route (the same rule shape as Halo's in this
// server's memory: one showcase server): per device (an id cookie), per IP address and for the whole server per day,
// and how many replies may stream at once. Ids and addresses are kept as keyed hashes, for a day at most.
const MINUTE = 60_000, HOUR = 3600_000, DAY = 24 * HOUR;
type Windows = [max: number, ms: number][];
const daily = () => { const n = Number(process.env.SHOWCASE_AI_DAILY || 300); return Number.isInteger(n) && n >= 0 ? n : 0; };
const RULE = {
  device: [[5, HOUR], [30, DAY]] as Windows,
  ip: [[20, HOUR], [100, DAY]] as Windows,
  app: (): Windows => [[daily(), DAY]],
  open: { device: 1, ip: 3, app: 10 },
};
const BURST: Windows = [[6, MINUTE]]; // a device's requests a minute, whatever the hour allows

const secret = randomBytes(32);
const hashed = (s: string) => createHmac("sha256", secret).update(s).digest("base64url").slice(0, 22);
const hits = new Map<string, number[]>();
const open = new Map<string, Set<string>>();

export const DEVICE_COOKIE = "showcase-device";
export const deviceOf = (req: Request) => /(?:^|;\s*)showcase-device=([\w-]{16,64})/.exec(req.headers.get("cookie") ?? "")?.[1] ?? null;
export const newDevice = () => randomUUID();
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "local");

export type Turn = { refused: Response } | { refused?: undefined; release: () => void };

export function refuse(status: number, error: string, retryAfter?: number) {
  return Response.json({ error }, { status, headers: retryAfter ? { "retry-after": String(retryAfter) } : {} });
}

/** Counts this request against its limits (all are looked at before any is counted), or says no (429, retry-after). */
export function takeTurn(req: Request, device: string): Turn {
  const now = Date.now();
  const who = { device: hashed(`d:${device}`), ip: hashed(`i:${ipOf(req)}`), app: "app" };
  const counters: { key: string; max: number; ms: number }[] = [];
  for (const by of ["device", "ip", "app"] as const) {
    const windows = by === "app" ? RULE.app() : [...RULE[by], ...(by === "device" ? BURST : [])];
    for (const [max, ms] of windows) counters.push({ key: `${by}:${who[by]}:${ms}`, max, ms });
  }
  let wait = 0;
  for (const c of counters) {
    const list = (hits.get(c.key) ?? []).filter((t) => t > now - c.ms);
    hits.set(c.key, list);
    if (list.length >= c.max) wait = Math.max(wait, list[0] + c.ms - now);
  }
  for (const by of ["device", "ip", "app"] as const) if ((open.get(`${by}:${who[by]}`)?.size ?? 0) >= RULE.open[by]) wait = Math.max(wait, 5_000);
  if (wait > 0) {
    const s = Math.ceil(wait / 1000), m = Math.ceil(s / 60);
    const words = s > 3600 ? "That is all for today. Try again tomorrow." : s > 90 ? `That is all for now. Try again in ${m} minutes.` : `Too many requests. Try again in ${s} ${s === 1 ? "second" : "seconds"}.`;
    return { refused: refuse(429, words, s) };
  }
  for (const c of counters) hits.get(c.key)!.push(now);
  const lease = randomUUID();
  for (const by of ["device", "ip", "app"] as const) {
    const k = `${by}:${who[by]}`;
    open.set(k, (open.get(k) ?? new Set()).add(lease));
  }
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      for (const by of ["device", "ip", "app"] as const) open.get(`${by}:${who[by]}`)?.delete(lease);
    },
  };
}

/** The response body, with `done` called once it has ended (sent, failed or cancelled). */
export function whenOver(body: ReadableStream<Uint8Array>, done: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(c) {
      try {
        const { value, done: end } = await reader.read();
        if (end) { done(); c.close(); } else c.enqueue(value);
      } catch (e) { done(); c.error(e); }
    },
    cancel(reason) { done(); return reader.cancel(reason); },
  });
}

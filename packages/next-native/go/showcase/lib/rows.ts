// Deterministic rows for the Big lists entry (the same on the server, in the client bundle and on the web).
export type Row = { id: number; title: string; subtitle: string; badge: string; hue: number };

const A = ["Invoice", "Order", "Ticket", "Payment", "Refund", "Shipment", "Quote", "Report"];
const B = ["Acme", "Globex", "Initech", "Umbrella", "Hooli", "Stark", "Wayne", "Wonka", "Tyrell", "Cyberdyne"];
const C = ["due tomorrow", "sent by email", "waiting for review", "paid by card", "on hold", "archived last week"];
const BADGES = ["New", "Paid", "Open", "Late"];

export function row(id: number): Row {
  return {
    id,
    title: `${A[id % A.length]} #${1000 + id} · ${B[(id * 7) % B.length]}`,
    subtitle: `${C[(id * 3) % C.length]}, ${((id * 37) % 900) / 10 + 10} EUR`,
    badge: BADGES[(id * 5) % BADGES.length],
    hue: (id * 47) % 360,
  };
}

export function rows(n: number, from = 0): Row[] {
  const out: Row[] = [];
  for (let i = from; i < from + n; i++) out.push(row(i));
  return out;
}

export const SERVER_SIZES = [10, 100, 10_000, 100_000];
export const CLIENT_SIZES = [10, 100, 10_000];
/** Above this a list draws one-line rows (100,000 two-line rows are ~60 MB of page). */
export const RICH_MAX = 10_000;
export const PAGE = 50;
export const INFINITE_MAX = 100_000;
